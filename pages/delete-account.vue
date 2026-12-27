<template>
  <LegalPage title="Delete your Veerify account">
    <p>
      Send an email to <a :href="mailto" data-testid="delete-account-email">{{ email }}</a> from the address you use in
      Veerify, with the subject "Delete my Veerify account". We may ask you to confirm that the account is yours. We
      delete it within 30 days and tell you when it's done.
    </p>
    <Button as-child class="mt-4 no-underline!">
      <a :href="mailto">Write the email</a>
    </Button>

    <h2>What we delete</h2>
    <ul>
      <li>Your account: name, email address, avatar, password, settings and linked GitHub account.</li>
      <li>Your sign-ins, API keys, notifications, registered devices and personal tasks.</li>
      <li>Workspaces where you are the only member, with everything in them.</li>
    </ul>

    <h2>What stays</h2>
    <ul>
      <li>
        Content you added to workspaces shared with others, such as tasks and comments. It belongs to the workspace and
        is no longer linked to your account. Tell us if you want your name removed from it too.
      </li>
      <li>Copies in backups, for about 30 days after the deletion.</li>
      <li>Anything the law requires us to keep.</li>
    </ul>
    <p>If you own a workspace with other members, make someone else an owner first, or tell us to delete it.</p>

    <h2>Delete only some data</h2>
    <p>
      You don't have to delete your account. You can delete your own posts, comments and files in Veerify, or write to
      the same address and tell us what to remove.
    </p>
    <p>
      {{ operator }} runs Veerify. See the <NuxtLink to="/privacy">Privacy Policy</NuxtLink> for how we handle your
      data.
    </p>
  </LegalPage>
</template>

<script>
import { LEGAL_EMAIL, LEGAL_OPERATOR } from '~/lib/legal'

export default {
  name: 'DeleteAccountPage',
  data() {
    return {
      email: LEGAL_EMAIL,
      operator: LEGAL_OPERATOR,
      mailto: `mailto:${LEGAL_EMAIL}?subject=${encodeURIComponent('Delete my Veerify account')}`,
    }
  },
}
</script>
