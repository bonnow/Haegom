// ==========================================
// 해곰 윈도우 앱 (Haegom.exe) — 켜져 있다는 표시와, 켜고 끄는 메뉴 (작업 표시줄 오른쪽 트레이 아이콘)
//   해곰의 본체는 런처(desktop\launcher.js)다. 이 앱은 런처를 켜고, 상태를 보여 주고, 꺼 달라고 부탁한다.
//
//   Haegom.exe          실행: 꺼져 있으면 켜고, 켜져 있으면 브라우저를 연다 (바로가기를 또 눌렀을 때도)
//   Haegom.exe --stop   종료: 켜져 있는 해곰을 끄고, 다 꺼질 때까지 기다린다 (설치 · 제거 프로그램이 쓴다)
//   그 밖의 인수(--no-open 등)는 런처에 그대로 넘긴다.
//
//   빌드: build.ps1 — 윈도우에 들어 있는 .NET Framework 컴파일러를 쓴다. 그래서 C# 5 문법까지만 쓴다.
// ==========================================
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Reflection;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("해곰")]
[assembly: AssemblyProduct("Haegom")]
[assembly: AssemblyCompany("Haegom")]

enum State { Off, Starting, On, Stopping, Failed }

static class Program
{
    // 설치 프로그램(haegom.iss)도 이 이름으로 켜져 있는지 본다
    const string MutexName = @"Local\HaegomTray";
    const string RunName = @"Local\HaegomTrayRun";
    const string QuitName = @"Local\HaegomTrayQuit";

    [STAThread]
    static int Main(string[] args)
    {
        bool stop = Array.IndexOf(args, "--stop") >= 0;
        bool first;
        using (var mutex = new Mutex(true, MutexName, out first))
        using (var run = new EventWaitHandle(false, EventResetMode.AutoReset, RunName))
        using (var quit = new EventWaitHandle(false, EventResetMode.AutoReset, QuitName))
        {
            if (!first)
            {
                if (!stop)
                {
                    run.Set();
                    return 0;
                }
                quit.Set();
                try
                {
                    if (!mutex.WaitOne(70000)) return 1;
                }
                catch (AbandonedMutexException) { }
                mutex.ReleaseMutex();
                return 0;
            }
            if (!stop)
            {
                Application.EnableVisualStyles();
                Application.Run(new Tray(args, run, quit));
            }
            mutex.ReleaseMutex();
            return 0;
        }
    }
}

sealed class Tray : ApplicationContext
{
    readonly string program = AppDomain.CurrentDomain.BaseDirectory;
    readonly string data;
    readonly string extra;
    readonly EventWaitHandle runAsked, quitAsked;
    readonly NotifyIcon icon = new NotifyIcon();
    readonly ToolStripMenuItem status, start, logs, quit;
    readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();

    Process launcher;
    State state = State.Off;
    int misses;               // 연달아 응답이 없던 횟수
    DateTime stopDeadline;
    int probing;              // 1 이면 응답을 묻는 중
    volatile int answer = -1; // 마지막 물음의 답: 1 응답함, 0 응답 없음, -1 아직 모름

    public Tray(string[] args, EventWaitHandle runAsked, EventWaitHandle quitAsked)
    {
        this.runAsked = runAsked;
        this.quitAsked = quitAsked;
        extra = string.Join(" ", Array.FindAll(args, a => Regex.IsMatch(a, "^--[a-z-]+$")));
        string home = Environment.GetEnvironmentVariable("HAEGOM_HOME");
        data = string.IsNullOrEmpty(home)
            ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Haegom")
            : Path.GetFullPath(home);

        status = new ToolStripMenuItem { Enabled = false };
        start = new ToolStripMenuItem("실행", null, delegate { Run(); });
        logs = new ToolStripMenuItem("기록 보기", null, delegate { Open(Path.Combine(data, "logs")); });
        quit = new ToolStripMenuItem("종료", null, delegate { Quit(); });
        var menu = new ContextMenuStrip();
        menu.Items.AddRange(new ToolStripItem[] { status, new ToolStripSeparator(), start, logs, quit });

        icon.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        icon.ContextMenuStrip = menu;
        // 왼쪽 클릭으로도 메뉴를 연다 (윈도우는 오른쪽 클릭에만 열어 준다)
        icon.MouseUp += delegate(object sender, MouseEventArgs e)
        {
            if (e.Button != MouseButtons.Left) return;
            var show = typeof(NotifyIcon).GetMethod("ShowContextMenu", BindingFlags.Instance | BindingFlags.NonPublic);
            if (show != null) show.Invoke(icon, null);
        };
        Show(State.Off);
        icon.Visible = true;

        timer.Interval = 1000;
        timer.Tick += delegate { Tick(); };
        timer.Start();
        Run();
    }

    // ------------------------------------------
    // 켜지고 꺼지는 것
    // ------------------------------------------
    void Run()
    {
        if (state == State.Starting || state == State.Stopping) return; // 켜지는 중이면 다 켜졌을 때 런처가 브라우저를 연다
        string address = Address();
        if (state == State.On && address != null)
        {
            Open(address);
            return;
        }
        try
        {
            launcher = Process.Start(new ProcessStartInfo
            {
                FileName = Path.Combine(program, @"runtime\node.exe"),
                Arguments = "\"" + Path.Combine(program, @"desktop\launcher.js") + "\" --quiet " + extra,
                WorkingDirectory = program,
                UseShellExecute = false,
                CreateNoWindow = true,
            });
            misses = 0;
            answer = -1;
            Show(State.Starting);
        }
        catch (Exception err)
        {
            Fail(err.Message);
        }
    }

    /// 1초마다: 부탁받은 것이 있는지, 런처가 끝났는지, 해곰이 응답하는지 본다
    void Tick()
    {
        if (quitAsked.WaitOne(0)) Quit();
        if (runAsked.WaitOne(0)) Run();

        if (launcher != null && launcher.HasExited)
        {
            int code = launcher.ExitCode;
            launcher.Dispose();
            launcher = null;
            if (state == State.Stopping)
            {
                Close();
                return;
            }
            if (code != 0)
            {
                Fail("켜는 중에 멈췄어요.");
                return;
            }
            // 정상으로 끝났다: 이미 켜져 있던 해곰의 브라우저만 열었거나, 다른 곳에서 껐다. 어느 쪽인지는 응답을 보고 안다
            Show(State.On);
        }

        if (state == State.Stopping)
        {
            // 런처를 이 앱이 켠 것이 아니면 끝난 것을 stop.request 가 사라진 것으로 안다
            if (launcher == null && !File.Exists(StopFile)) Close();
            else if (DateTime.UtcNow > stopDeadline)
            {
                Show(State.On);
                icon.ShowBalloonTip(8000, "해곰이 아직 꺼지지 않았어요", "잠시 뒤에 다시 종료해 주세요.", ToolTipIcon.Warning);
            }
            return;
        }
        if (state != State.Starting && state != State.On) return;

        int got = answer;
        answer = -1;
        if (got == 1)
        {
            misses = 0;
            if (state == State.Starting) Show(State.On);
        }
        else if (got == 0 && state == State.On)
        {
            misses++;
            // 런처가 살아 있으면 앱 서버를 다시 켜는 중이다 — 런처까지 없으면 밖에서 끈 것이니 같이 닫는다
            if (launcher == null && misses >= 3)
            {
                Close();
                return;
            }
        }
        Probe();
    }

    /// 응답을 묻는 동안 메뉴가 멈추지 않게 뒤에서 묻는다
    void Probe()
    {
        if (Interlocked.Exchange(ref probing, 1) == 1) return;
        string address = Address();
        ThreadPool.QueueUserWorkItem(delegate
        {
            int result = 0;
            try
            {
                if (address != null)
                {
                    var req = (HttpWebRequest)WebRequest.Create(address.Replace("localhost", "127.0.0.1") + "healthz");
                    req.Proxy = null; // 이 PC 안의 주소다 — 회사 프록시를 거치지 않는다
                    req.Timeout = 1500;
                    using (var res = (HttpWebResponse)req.GetResponse())
                        if (res.StatusCode == HttpStatusCode.OK) result = 1;
                }
            }
            catch (Exception) { }
            answer = result;
            Interlocked.Exchange(ref probing, 0);
        });
    }

    // ------------------------------------------
    // 종료 — stop.request 파일로 부탁하고, 런처가 앱 서버 → DB 순서로 다 끌 때까지 기다린다
    // ------------------------------------------
    string StopFile { get { return Path.Combine(data, "stop.request"); } }

    void Quit()
    {
        if (state == State.Stopping) return;
        if (launcher == null && state != State.On)
        {
            Close();
            return;
        }
        try
        {
            File.WriteAllText(StopFile, "");
        }
        catch (Exception err)
        {
            icon.ShowBalloonTip(8000, "해곰을 끄지 못했어요", err.Message, ToolTipIcon.Error);
            return;
        }
        stopDeadline = DateTime.UtcNow.AddSeconds(60);
        Show(State.Stopping);
    }

    void Close()
    {
        timer.Stop();
        icon.Visible = false;
        icon.Dispose();
        ExitThread();
    }

    // ------------------------------------------
    // 보여 주기
    // ------------------------------------------
    string Address()
    {
        try
        {
            var m = Regex.Match(File.ReadAllText(Path.Combine(data, "config.json")), "\"appPort\"\\s*:\\s*(\\d+)");
            return m.Success ? "http://localhost:" + m.Groups[1].Value + "/" : null;
        }
        catch (Exception)
        {
            return null;
        }
    }

    static void Open(string target)
    {
        try
        {
            Process.Start(new ProcessStartInfo(target) { UseShellExecute = true });
        }
        catch (Exception) { }
    }

    void Show(State next)
    {
        state = next;
        string label =
            next == State.On ? "해곰이 켜져 있어요" :
            next == State.Starting ? "해곰을 켜는 중이에요…" :
            next == State.Stopping ? "해곰을 끄는 중이에요…" :
            next == State.Failed ? "해곰을 켜지 못했어요" : "해곰이 꺼져 있어요";
        icon.Text = label;
        status.Text = label;
        start.Enabled = next != State.Starting && next != State.Stopping;
        logs.Visible = next == State.Failed;
        quit.Enabled = next != State.Stopping;
    }

    void Fail(string why)
    {
        Show(State.Failed);
        icon.ShowBalloonTip(8000, "해곰을 켜지 못했어요", why + " 이 아이콘을 눌러 다시 실행하거나 기록을 볼 수 있어요.", ToolTipIcon.Error);
    }
}
