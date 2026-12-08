<script>
import TasksPage from './index.vue'

/** The caller's personal tasks: the Tasks board and list, in their personal space (`ME-12`). */
export default {
  name: 'PersonalTasksPage',
  extends: TasksPage,
  data() {
    return { personalPage: true }
  },
  created() {
    useHead({ title: 'Personal tasks' })
  },
}
</script>
