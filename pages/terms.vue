<template>
  <LegalPage title="Terms of Service">
    <p>
      These terms are between you and {{ operator }}, Norway ("we"). They cover app.veerify.io, the public pages it
      serves and the Veerify Android app. By creating an account or using Veerify, you accept them. If you use Veerify
      for a company, you accept them for that company and confirm that you may.
    </p>

    <h2>Your account</h2>
    <ul>
      <li>You must be at least 18, or have a parent or guardian who accepts these terms for you.</li>
      <li>Give correct information, and keep your password and API keys to yourself.</li>
      <li>You are responsible for what happens through your account. Tell us at once if someone else has used it.</li>
    </ul>

    <h2>Your content</h2>
    <p>
      What you put into Veerify stays yours. You let us store, process and show it as needed to run Veerify for you,
      including showing it publicly where you have made it public. You must have the right to use what you add.
    </p>
    <p>
      If you collect other people's personal data with Veerify, you are responsible for having the right to, and for
      telling them about it. We process that data on your instructions, as the
      <NuxtLink to="/privacy">Privacy Policy</NuxtLink> describes. Write to us if you need a data processing agreement.
    </p>

    <h2>What you may not do</h2>
    <ul>
      <li>Break the law or other people's rights.</li>
      <li>Send spam, or email people who have not agreed to it.</li>
      <li>Upload malware, or content that is abusive, hateful or sexually exploitative.</li>
      <li>Try to get into other people's data, overload the service or get around its limits.</li>
      <li>Pretend to be someone else.</li>
    </ul>

    <h2>The service</h2>
    <p>
      We work to keep Veerify available and secure, but it is provided as it is, without a guarantee that it is free of
      faults or always up. Features can change. Keep your own copy of anything you can't afford to lose.
    </p>
    <p>Veerify is free to use today. If we introduce paid plans, you pay nothing unless you choose one.</p>
    <p>Services you connect to Veerify, such as GitHub or an AI provider, have their own terms and may charge you.</p>

    <h2>Open source</h2>
    <p>
      Veerify's source code is available under the
      <a href="https://github.com/Frogbyte-io/veerify/blob/main/LICENSE" target="_blank" rel="noopener noreferrer"
        >GNU AGPL v3</a
      >. That licence, not these terms, covers your use of the code. The Veerify name and logo are ours.
    </p>

    <h2>Ending it</h2>
    <p>
      You can stop at any time and <NuxtLink to="/delete-account">ask us to delete your account</NuxtLink>. We can
      suspend or close an account that breaks these terms or puts others at risk. Unless it is urgent or the law
      prevents it, we tell you first and give you a chance to fix it. If we shut Veerify down, we give you reasonable
      notice and time to get your data out.
    </p>

    <h2>Liability</h2>
    <p>
      As far as the law allows, we are not liable for indirect loss, such as lost profit or lost data. Our total
      liability is limited to what you paid us for Veerify in the 12 months before the claim. These limits don't apply
      to intent or gross negligence, or to rights that consumers have by law.
    </p>

    <h2>Law and disputes</h2>
    <p>
      Norwegian law applies, and disputes go to the Norwegian courts. If you are a consumer, you keep the protection and
      the courts that the law of your home country gives you.
    </p>

    <h2>Changes</h2>
    <p>
      We may change these terms. If a change matters, we tell you by email or in Veerify at least 30 days before it
      applies. If you don't agree, you can stop using Veerify before then.
    </p>

    <h2>Contact</h2>
    <p>
      {{ operator }}, Norway, <a :href="`mailto:${email}`">{{ email }}</a>
    </p>
  </LegalPage>
</template>

<script>
import { LEGAL_EMAIL, LEGAL_OPERATOR } from '~/lib/legal'

export default {
  name: 'TermsPage',
  data() {
    return { email: LEGAL_EMAIL, operator: LEGAL_OPERATOR }
  },
}
</script>
