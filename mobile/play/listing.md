# Google Play listing

What goes into Play Console for `io.veerify.app`. Steps: `docs/android-app.md`, Releases. Change the text here first, then
in Play Console.

## Store listing

- **App name** (max 30): Veerify
- **Category:** Business
- **Tags:** pick from what Play Console offers
- **Icon:** `icon-512.png`
- **Feature graphic:** `feature-1024x500.png`
- **Phone screenshots:** `screenshots/`, in order (1080×1920, from the app on an emulator with sample data)

**Short description** (max 80):

> Feedback, tasks, support inbox and uptime alerts for your product team.

**Full description** (max 4000):

> Veerify keeps your users' feedback, your team's tasks and your support inbox in one place. The app brings your
> workspace to your phone and notifies you when something needs you.
>
> NOTIFICATIONS THAT MATTER
> Get a push notification when a task is assigned to you or due, when a customer writes, or when new feedback arrives.
> Tap it to open the right page. You choose which ones you get.
>
> FEEDBACK
> Collect ideas and bug reports on public or private boards, let users vote, and show what is planned and done.
>
> TASKS
> Plan work on boards and lists, comment, set due dates and see what to focus on today. Link tasks to GitHub issues.
>
> INBOX
> Answer support email and website forms together with your team.
>
> STATUS
> Watch your sites and services, and see at once when one goes down.
>
> You need a Veerify account. Create one in the app or at app.veerify.io, or sign in with GitHub.
>
> Veerify is open source: github.com/Frogbyte-io/veerify

## App content

| Question           | Answer                                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------------------- |
| Privacy policy     | `https://app.veerify.io/privacy` (must be live first)                                                   |
| Ads                | No                                                                                                      |
| App access         | All or some functionality is restricted: give the review account (email and password, no two-factor)    |
| Content rating     | Category: all other app types. Users can communicate and share content: yes. No violence, sex, gambling |
| Target audience    | 18 and over                                                                                             |
| News app           | No                                                                                                      |
| Government app     | No                                                                                                      |
| Financial features | None                                                                                                    |
| Health features    | None                                                                                                    |
| Advertising ID     | Not used                                                                                                |

## Data safety

The app shows the Veerify server's own pages, so what those pages send counts as collected by the app.

- Collects or shares user data: **yes, collects**. Encrypted in transit: **yes** (release builds refuse plain http).
- Accounts: email and password, and OAuth (GitHub).
- Deletion URL: `https://app.veerify.io/delete-account` (must be live first).
- Shared: **no**. Hosting, email, storage and Firebase work for Veerify, and data goes to services such as GitHub or
  Discord only when the user connects them.
- No advertising and no analytics SDK, no crash reporting, no location, no contacts.

| Data type                        | What it is                                        | Required | Purpose                               |
| -------------------------------- | ------------------------------------------------- | -------- | ------------------------------------- |
| Personal info: name              | Account name                                      | Yes      | App functionality, account management |
| Personal info: email address     | Account email                                     | Yes      | App functionality, account management |
| Personal info: user IDs          | Account id, linked GitHub login                   | Yes      | App functionality, account management |
| Messages: emails                 | Support email read and answered in the Inbox      | No       | App functionality                     |
| Messages: other in-app messages  | Comments and support conversations                | No       | App functionality                     |
| Photos and videos: photos        | Avatars and images attached to tasks and feedback | No       | App functionality                     |
| Files and docs                   | Attachments                                       | No       | App functionality                     |
| App activity: other user content | Feedback, votes, tasks, projects                  | No       | App functionality                     |
| Device or other IDs              | Firebase token, only while push is on             | No       | App functionality (notifications)     |

The IP address and browser name of each sign-in are kept with the session for security. Mention them in the privacy
policy; Play has no separate data type for them.

Check this table again whenever a tool that collects something new becomes available in the app.
