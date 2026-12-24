// ==========================================
// 해곰 윈도우 앱 (Haegom.exe) — 해곰 화면을 보여 주는 창과, 켜고 끄는 메뉴 (작업 표시줄 오른쪽 트레이 아이콘)
//   해곰의 본체는 런처(desktop\launcher.js)다. 이 앱은 런처를 켜고, 화면을 자기 창에 띄우고, 꺼 달라고 부탁한다.
//
//   Haegom.exe               꺼져 있으면 켜고 창을 띄운다. 켜져 있으면 창만 앞으로 (바로가기를 또 눌렀을 때도)
//   Haegom.exe --stop        켜져 있는 해곰을 끄고, 다 꺼질 때까지 기다린다 (설치 · 제거 프로그램이 쓴다)
//   Haegom.exe haegom://…    브라우저에서 한 로그인을 이 앱에서 마무리한다 (backend\auth\appReturn.js)
//
//   창을 닫아도 해곰은 계속 켜져 있다 — 다른 사람이 쓰고 있을 수 있고, 예약한 일도 돌아야 한다. 끄는 것은 "종료".
//   화면은 WebView2 (윈도우 11 과 요즘 윈도우 10 에 들어 있다) 로 그린다. 없는 PC 에서는 예전처럼 브라우저로 연다.
//
//   빌드: build.ps1 — 윈도우에 들어 있는 .NET Framework 컴파일러를 쓴다. 그래서 C# 5 문법까지만 쓴다.
// ==========================================
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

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

    // 두 번째로 켜진 쪽이 먼저 켜진 쪽의 창을 앞으로 나오게 허락한다
    [DllImport("user32.dll")]
    static extern bool AllowSetForegroundWindow(int processId);

    [STAThread]
    static int Main(string[] args)
    {
        bool stop = Array.IndexOf(args, "--stop") >= 0;
        string link = Array.Find(args, a => a.StartsWith("haegom:", StringComparison.OrdinalIgnoreCase));
        bool first;
        using (var mutex = new Mutex(true, MutexName, out first))
        using (var run = new EventWaitHandle(false, EventResetMode.AutoReset, RunName))
        using (var quit = new EventWaitHandle(false, EventResetMode.AutoReset, QuitName))
        {
            if (!first)
            {
                if (!stop)
                {
                    if (link != null) App.LeaveLink(link);
                    AllowSetForegroundWindow(-1);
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
                Application.Run(new App(link, run, quit));
            }
            mutex.ReleaseMutex();
            return 0;
        }
    }
}

sealed class App : ApplicationContext
{
    readonly string program = AppDomain.CurrentDomain.BaseDirectory;
    readonly string data = DataHome();
    readonly EventWaitHandle runAsked, quitAsked;
    readonly NotifyIcon icon = new NotifyIcon();
    readonly ToolStripMenuItem status, start, browser, logs, quit;
    readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();

    Process launcher;
    State state = State.Off;
    int misses;               // 연달아 응답이 없던 횟수
    DateTime stopDeadline;
    int probing;              // 1 이면 응답을 묻는 중
    volatile int answer = -1; // 마지막 물음의 답: 1 응답함, 0 응답 없음, -1 아직 모름
    int beat;
    volatile string ready;    // 런처가 알려 준, 열 주소
    string home;              // http://localhost:포트/
    string pending;           // 켜지기 전에 받은, 돌아갈 경로

    Form window;
    WebView2 web;
    Label cover;              // 켜지는 동안 창에 보이는 안내
    Button off;               // 창 위쪽의 "해곰 종료"
    Button again;             // 켜지 못했을 때: 다시 실행
    volatile string reason;   // 런처가 알려 준, 켜지 못한 까닭
    string why = "";
    bool webReady, webFailed;
    string wanted;            // 창이 준비되면 열 주소

    public App(string link, EventWaitHandle runAsked, EventWaitHandle quitAsked)
    {
        this.runAsked = runAsked;
        this.quitAsked = quitAsked;
        pending = ReturnPath(link);

        status = new ToolStripMenuItem { Enabled = false };
        start = new ToolStripMenuItem("열기", null, delegate { Run(); });
        browser = new ToolStripMenuItem("브라우저로 열기", null, delegate { if (home != null) Open(home); });
        logs = new ToolStripMenuItem("기록 보기", null, delegate { Open(Path.Combine(data, "logs")); });
        quit = new ToolStripMenuItem("종료", null, delegate { Quit(); });
        var menu = new ContextMenuStrip();
        menu.Items.AddRange(new ToolStripItem[] { status, new ToolStripSeparator(), start, browser, logs, new ToolStripSeparator(), quit });

        icon.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        icon.ContextMenuStrip = menu;
        // 왼쪽 클릭으로도 메뉴를 연다 (윈도우는 오른쪽 클릭에만 열어 준다)
        icon.MouseUp += delegate(object sender, MouseEventArgs e)
        {
            if (e.Button != MouseButtons.Left) return;
            var show = typeof(NotifyIcon).GetMethod("ShowContextMenu", BindingFlags.Instance | BindingFlags.NonPublic);
            if (show != null) show.Invoke(icon, null);
        };
        BuildWindow();
        Show(State.Off);
        icon.Visible = true;

        timer.Interval = 250;
        timer.Tick += delegate { Tick(); };
        timer.Start();
        Run();
    }

    // ------------------------------------------
    // 켜지고 꺼지는 것
    // ------------------------------------------
    void Run()
    {
        if (state == State.Stopping) return;
        if (webFailed)
        {
            if (state == State.On && home != null) Open(home);
        }
        else ShowWindow();
        if (state == State.Starting || state == State.On) return;
        try
        {
            ready = null;
            reason = null;
            launcher = Process.Start(new ProcessStartInfo
            {
                FileName = Path.Combine(program, @"runtime\node.exe"),
                Arguments = "\"" + Path.Combine(program, @"desktop\launcher.js") + "\" --quiet --app",
                WorkingDirectory = program,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                StandardOutputEncoding = Encoding.UTF8,
            });
            // 런처의 한 줄: HAEGOM_READY {"url": …} — 다 켜졌다
            launcher.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e)
            {
                if (e.Data == null) return;
                if (e.Data.StartsWith("HAEGOM_FAILED "))
                {
                    var f = Regex.Match(e.Data, "\"reason\":\"((?:[^\"\\\\]|\\\\.)*)\"");
                    if (f.Success) reason = Regex.Unescape(f.Groups[1].Value);
                    return;
                }
                if (!e.Data.StartsWith("HAEGOM_READY ")) return;
                var m = Regex.Match(e.Data, "\"url\":\"(http://localhost:\\d+/[^\"\\\\]*)\"");
                if (m.Success) ready = m.Groups[1].Value;
            };
            launcher.BeginOutputReadLine();
            misses = 0;
            answer = -1;
            Show(State.Starting);
        }
        catch (Exception err)
        {
            Fail(err.Message);
        }
    }

    /// 부탁받은 것이 있는지, 런처가 끝났는지, 해곰이 응답하는지 본다
    void Tick()
    {
        if (quitAsked.WaitOne(0)) Quit();
        if (runAsked.WaitOne(0))
        {
            string path = ReturnPath(TakeLink());
            if (path != null && state == State.On) Go(home + path.Substring(1));
            else if (path != null) pending = path;
            Run();
        }

        string url = ready;
        if (url != null && state != State.Stopping)
        {
            ready = null;
            home = new Uri(new Uri(url), "/").AbsoluteUri;
            Show(State.On);
            Go(pending != null ? home + pending.Substring(1) : url);
            pending = null;
        }

        if (launcher != null && launcher.HasExited)
        {
            launcher.WaitForExit(); // 남은 출력까지 읽는다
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
                Fail(reason ?? "켜는 중에 멈췄어요.");
                return;
            }
            // 정상으로 끝났다: 이미 켜져 있던 해곰의 주소만 알려 줬거나, 다른 곳에서 껐다. 어느 쪽인지는 응답을 보고 안다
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
        if (state != State.On || ++beat % 4 != 0) return;

        int got = answer;
        answer = -1;
        if (got == 1) misses = 0;
        else if (got == 0)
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
        string address = home;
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

    /// 창의 "해곰 종료" — 잘못 누르면 같이 쓰는 사람도 끊기므로 한 번 묻는다
    void AskQuit()
    {
        if (state == State.On)
        {
            var answer = MessageBox.Show(window, "해곰을 끌까요?\n\n다시 켤 때까지 다른 사람도 해곰을 쓸 수 없고, 예약한 일도 돌지 않아요.", "해곰 종료", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
            if (answer != DialogResult.Yes) return;
        }
        Quit();
    }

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
        closing = true;
        window.Close();
        ExitThread();
    }

    // ------------------------------------------
    // 창
    // ------------------------------------------
    bool closing;

    void BuildWindow()
    {
        var screen = Screen.PrimaryScreen.WorkingArea;
        window = new Form
        {
            Text = "해곰",
            Icon = icon.Icon,
            Size = new Size(Math.Min(1280, screen.Width), Math.Min(860, screen.Height)),
            MinimumSize = new Size(420, 480),
            StartPosition = FormStartPosition.CenterScreen,
        };
        // 닫기 단추는 창만 감춘다 — 다시 열면 보던 화면 그대로
        window.FormClosing += delegate(object sender, FormClosingEventArgs e)
        {
            if (closing || e.CloseReason != CloseReason.UserClosing) return;
            e.Cancel = true;
            window.Hide();
        };
        cover = new Label { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter, BackColor = Color.White, ForeColor = Color.DimGray, Font = new Font("Malgun Gothic", 12f) };
        again = new Button { Text = "다시 실행", AutoSize = true, Visible = false, Font = cover.Font, ForeColor = Color.Black, Padding = new Padding(12, 4, 12, 4) };
        again.Click += delegate { Run(); };
        cover.Controls.Add(again);
        cover.Resize += delegate { again.Location = new Point((cover.Width - again.Width) / 2, cover.Height / 2 + 90); };
        web = new WebView2 { Dock = DockStyle.Fill };
        // 끄는 단추는 늘 보이는 곳에 — 창을 닫는 것은 끄는 것이 아니라서, 어디서 끄는지 보여야 한다
        off = new Button { Text = "해곰 종료", AutoSize = true, Dock = DockStyle.Right, FlatStyle = FlatStyle.Flat, Font = new Font("Malgun Gothic", 9f), TabStop = false };
        off.FlatAppearance.BorderSize = 0;
        off.Click += delegate { AskQuit(); };
        var bar = new Panel { Dock = DockStyle.Top, Height = off.PreferredSize.Height, BackColor = Color.WhiteSmoke };
        bar.Controls.Add(off);
        var body = new Panel { Dock = DockStyle.Fill };
        body.Controls.Add(web);
        body.Controls.Add(cover);
        cover.BringToFront();
        window.Controls.Add(body);
        window.Controls.Add(bar);
        BuildWeb();
    }

    async void BuildWeb()
    {
        try
        {
            var environment = await CoreWebView2Environment.CreateAsync(null, Path.Combine(data, "webview"), null);
            await web.EnsureCoreWebView2Async(environment);
        }
        catch (Exception)
        {
            // WebView2 가 없는 PC — 예전처럼 브라우저로 연다
            if (closing) return;
            webFailed = true;
            window.Hide();
            if (wanted != null) Open(wanted);
            return;
        }
        var core = web.CoreWebView2;
        core.Settings.UserAgent += " HaegomApp/1"; // 서버가 앱 창인 것을 안다 (appReturn.js)
        core.Settings.IsStatusBarEnabled = false;
        core.NewWindowRequested += delegate(object sender, CoreWebView2NewWindowRequestedEventArgs e)
        {
            e.Handled = true; // 새 창으로 여는 링크는 브라우저로
            OpenOutside(e.Uri);
        };
        core.NavigationStarting += delegate(object sender, CoreWebView2NavigationStartingEventArgs e)
        {
            // Google 은 앱 안의 창에서 로그인하지 못하게 한다. 회사 로그인(SSO)은 앱 창에서 그대로 한다
            Uri to;
            if (!Uri.TryCreate(e.Uri, UriKind.Absolute, out to) || to.Host != "accounts.google.com") return;
            e.Cancel = true;
            OpenOutside(e.Uri);
        };
        core.NavigationCompleted += delegate(object sender, CoreWebView2NavigationCompletedEventArgs e)
        {
            // 앱 서버가 다시 켜지는 중일 수 있다 — 잠시 뒤에 다시
            if (e.IsSuccess || e.WebErrorStatus == CoreWebView2WebErrorStatus.OperationCanceled) return;
            if (e.WebErrorStatus != CoreWebView2WebErrorStatus.CannotConnect && e.WebErrorStatus != CoreWebView2WebErrorStatus.ConnectionReset) return;
            var again = new System.Windows.Forms.Timer { Interval = 1500 };
            again.Tick += delegate
            {
                again.Dispose();
                if (!closing && state == State.On) core.Reload();
            };
            again.Start();
        };
        core.ProcessFailed += delegate(object sender, CoreWebView2ProcessFailedEventArgs e)
        {
            if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited) core.Reload();
        };
        webReady = true;
        if (wanted != null) core.Navigate(wanted);
        wanted = null;
    }

    void Go(string url)
    {
        if (webFailed) Open(url);
        else if (webReady) web.CoreWebView2.Navigate(url);
        else wanted = url;
    }

    void ShowWindow()
    {
        window.Show();
        if (window.WindowState == FormWindowState.Minimized) window.WindowState = FormWindowState.Normal;
        window.Activate();
    }

    static void OpenOutside(string url)
    {
        Uri to;
        if (!Uri.TryCreate(url, UriKind.Absolute, out to)) return;
        if (Array.IndexOf(new[] { "http", "https", "mailto", "tel" }, to.Scheme) >= 0) Open(to.AbsoluteUri);
    }

    // ------------------------------------------
    // 브라우저에서 로그인을 마치고 돌아온 주소 (haegom://return?to=…)
    // ------------------------------------------
    static string DataHome()
    {
        string home = Environment.GetEnvironmentVariable("HAEGOM_HOME");
        return string.IsNullOrEmpty(home)
            ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Haegom")
            : Path.GetFullPath(home);
    }

    static string LinkFile { get { return Path.Combine(DataHome(), "app.link"); } }

    /// 이미 켜져 있는 앱에게 넘길 주소를 적어 둔다 (이 사용자만 읽는 폴더다)
    public static void LeaveLink(string link)
    {
        try { File.WriteAllText(LinkFile, link); }
        catch (Exception) { }
    }

    static string TakeLink()
    {
        try
        {
            if (!File.Exists(LinkFile)) return null;
            string link = File.ReadAllText(LinkFile);
            File.Delete(LinkFile);
            return link;
        }
        catch (Exception)
        {
            return null;
        }
    }

    /// 로그인을 마치는 두 주소만 받는다 — 아무 웹페이지나 이 앱을 다른 화면으로 보내지 못하게
    static string ReturnPath(string link)
    {
        var m = Regex.Match(link ?? "", @"^haegom://return/?\?to=([^&#]+)$");
        if (!m.Success) return null;
        string to = Uri.UnescapeDataString(m.Groups[1].Value);
        return Regex.IsMatch(to, @"^/api/(account/google|auth/oidc/[A-Za-z0-9_.-]+)/callback\?[^#\s]*$") ? to : null;
    }

    // ------------------------------------------
    // 보여 주기
    // ------------------------------------------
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
        start.Text = next == State.Off || next == State.Failed ? "실행" : "열기";
        start.Enabled = next != State.Stopping;
        browser.Enabled = next == State.On;
        cover.Text = next == State.Failed ? label + "\n\n" + why : label;
        again.Visible = next == State.Failed;
        cover.Visible = next != State.On;
        logs.Visible = next == State.Failed;
        quit.Enabled = next != State.Stopping;
        off.Enabled = next != State.Stopping;
    }

    void Fail(string because)
    {
        why = because;
        Show(State.Failed);
        icon.ShowBalloonTip(8000, "해곰을 켜지 못했어요", because + " 이 아이콘을 눌러 다시 실행하거나 기록을 볼 수 있어요.", ToolTipIcon.Error);
    }
}
