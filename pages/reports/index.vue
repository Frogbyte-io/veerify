<template>
  <PageContainer data-testid="reports-unavailable">
    <PageHeader title="Analytics" />
    <section class="max-w-xl rounded-lg border bg-card p-4" aria-labelledby="reports-status">
      <h2 id="reports-status" class="text-[15px] font-semibold text-card-foreground">Reporting is not available yet</h2>
      <p class="mt-1 text-[13px] text-muted-foreground">
        Analytics will appear here when reporting is available. No report data is currently shown.
      </p>
    </section>
  </PageContainer>
</template>

<script>
export default {
  name: 'ReportsPage',
  created() {
    useHead({ title: 'Analytics' })
  },
}
</script>
