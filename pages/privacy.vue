<template>
  <LegalPage title="Privacy Policy">
    <p>
      Veerify is run by {{ operator }}, Norway. This policy covers app.veerify.io, the public pages it serves and the
      Veerify Android app. Questions or requests: <a :href="`mailto:${email}`">{{ email }}</a
      >.
    </p>

    <h2>Who is responsible</h2>
    <ul>
      <li>
        <strong>Your account:</strong> {{ operator }} is the controller. We decide how your account data is used, as
        described here.
      </li>
      <li>
        <strong>What a workspace collects:</strong> feedback, support conversations, newsletter subscribers, tasks and
        similar content belong to the workspace that collects them. That workspace is the controller and we process the
        data for it. If you wrote to a company that uses Veerify, contact that company first. We will help if you can't
        reach them.
      </li>
    </ul>

    <h2>What we collect</h2>
    <ul>
      <li>
        <strong>Account:</strong> name, email address, avatar, settings, and your password as a hash we can't read. If
        you use GitHub: your GitHub ID, username, profile picture and the access tokens GitHub gives us, stored
        encrypted.
      </li>
      <li>
        <strong>Sign-ins:</strong> the IP address and browser of each sign-in, so that we can keep accounts safe. The IP
        address of requests is also used to stop abuse.
      </li>
      <li>
        <strong>Content:</strong> what you and others put into Veerify, such as feedback, votes, comments, tasks,
        messages and files.
      </li>
      <li>
        <strong>Notifications:</strong> if you turn on push, an address for your browser or a token for your phone. We
        delete it when you turn push off on that device.
      </li>
    </ul>
    <p>We have no ads or advertising trackers, and we don't sell personal data.</p>

    <h2>Why we use it</h2>
    <ul>
      <li>To provide Veerify and your account, and to send the emails that go with it (our agreement with you).</li>
      <li>To keep Veerify secure, prevent abuse and fix faults (our legitimate interest).</li>
      <li>To send push notifications, when you have turned them on (your consent, which you can withdraw).</li>
      <li>To meet legal obligations.</li>
    </ul>

    <h2>Who else handles data</h2>
    <p>Veerify runs on servers in Norway. These companies process data for us:</p>
    <ul>
      <li><strong>Cloudflare:</strong> network traffic, uploaded files, backups and some email.</li>
      <li><strong>Resend:</strong> account email, such as sign-in links and notifications.</li>
      <li><strong>Amazon Web Services:</strong> sending and receiving email for the Inbox.</li>
      <li>
        <strong>Google Firebase:</strong> push notifications to the Android app. Google handles the notification's text
        on the way.
      </li>
      <li>
        <strong>Your browser's push service</strong> (for example Google, Mozilla or Apple): push notifications to
        browsers. The text is encrypted.
      </li>
    </ul>
    <p>
      Data also goes to services that you or your workspace connect, such as GitHub, Discord, Google Search Console, an
      AI provider or an AI assistant. Veerify sends them what the feature needs, and their own terms apply. AI features
      run only with a key the workspace has added.
    </p>
    <p>
      Some of these companies are in the United States or can access data from there. Such transfers use the safeguards
      the GDPR requires, such as the EU's standard contractual clauses.
    </p>
    <p>We otherwise share data only when the law requires it.</p>

    <h2>Public content</h2>
    <p>
      Posts, votes and comments on a public board can be seen by anyone and found by search engines. Don't put private
      information there.
    </p>

    <h2>Cookies</h2>
    <p>
      We use only cookies Veerify needs: to keep you signed in, and to remember a visitor's own posts and votes on
      public boards. Your browser also stores choices such as light or dark mode.
    </p>

    <h2>How long we keep it</h2>
    <ul>
      <li>Account data: until your account is deleted.</li>
      <li>Workspace content: until the workspace deletes it, or the workspace itself is deleted.</li>
      <li>Conversations in the Inbox's Trash: 30 days. Status check history: 90 days.</li>
      <li>Backups: about 30 days after the data was deleted.</li>
    </ul>

    <h2>Your rights</h2>
    <p>
      You can ask to see, correct, export or delete your data, and object to or limit how we use it. You can change your
      name, email and notifications in Settings, and
      <NuxtLink to="/delete-account">ask us to delete your account</NuxtLink>. For anything else, write to
      <a :href="`mailto:${email}`">{{ email }}</a
      >. We answer within 30 days.
    </p>
    <p>
      You can also complain to the Norwegian Data Protection Authority,
      <a href="https://www.datatilsynet.no/en/" target="_blank" rel="noopener noreferrer">Datatilsynet</a>, or the
      authority where you live.
    </p>

    <h2>Changes</h2>
    <p>
      We update this page when something changes, along with the date at the top. If a change matters to you, we tell
      you by email or in Veerify first.
    </p>
  </LegalPage>
</template>

<script>
import { LEGAL_EMAIL, LEGAL_OPERATOR } from '~/lib/legal'

export default {
  name: 'PrivacyPage',
  data() {
    return { email: LEGAL_EMAIL, operator: LEGAL_OPERATOR }
  },
}
</script>
