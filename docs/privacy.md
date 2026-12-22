# Privacy policy · 개인정보 처리 안내

Last updated: 2026-12-22

**한 줄 요약:** 해곰은 사무실 PC 안에서 돌아요. 만든 사람(guud)에게 사용 기록이나 대화 내용을 보내지 않아요. 밖으로 나가는 것은 아래에 적힌 것뿐이에요.

Haegom is installed on a computer the office owns. Chats, accounts, files, settings and logs are stored on that computer. The developer (guud) does not receive them. There is no telemetry, no analytics and no crash reporting.

## What Haegom sends without being asked

| What | To | Contains | Turn off |
|---|---|---|---|
| New-version check, once a day | `api.github.com` | A request for this project's public release list. No information about the computer or its users. | Settings › This PC › Version · updates |

Haegom only tells you a new version exists. It never downloads or installs one by itself.

## What Haegom sends because someone set it up

Each of these happens only after a person in the office turns it on.

| When | To | Contains |
|---|---|---|
| An outside AI is connected (OpenAI, Anthropic, Google, and others) | That AI provider | The question and the material needed to answer it. The provider's own terms apply. Not connecting one keeps every answer on the computer. |
| Internet search is used in an answer | The connected AI provider, or the search service the administrator chose | The search query. |
| A mail, calendar or work tool is connected (Google, Microsoft, Naver, Slack, ServiceNow, and others) | That service | What is needed to do the task that was asked for — for example reading a calendar or sending a mail the user confirmed. |
| An on-device AI model is downloaded | The Ollama model library | A request for the model file. |
| Outside access (Haegom Pro) is turned on | `api.haegom.com` and the Haegom relay; Let's Encrypt; Polar (payment) | The office's address name, the number of people allowed outside access, and the subscription code. Traffic passes through the relay encrypted; the relay cannot read it. Payment details are entered at Polar, not in Haegom. |

## What stays on the computer

- Conversations, memories, calendars, to-dos and files.
- Usage counts and the 👍 / 👎 marks on answers. These are for the office's own administrator and do not leave the computer. Administrators cannot read other people's conversations.
- Keys and passwords for connected services, stored encrypted.

## Installing and removing

The Windows installer asks before adding a start-up entry or a desktop shortcut. While Haegom is running it keeps the computer from going to sleep so that others in the office can reach it (the screen may still turn off); first-run setup says so, and quitting Haegom ends it. Remove Haegom from Windows Settings › Apps › Installed apps. The office's data folder (`%LOCALAPPDATA%\Haegom`) is kept so a reinstall can pick it up; delete that folder to erase everything.

## Contact

Questions: open an issue at <https://github.com/bonnow/Haegom/issues>.
