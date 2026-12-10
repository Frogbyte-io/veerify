import { describe, expect, it } from 'vitest'
import { renderTaskMarkdown } from '../lib/task-markdown'

describe('task markdown', () => {
  it('renders headings, emphasis, lists and code', () => {
    const html = renderTaskMarkdown('## Goal\n- **Title** — large\n- `code`\n\n1. one')
    expect(html).toContain('<h2>Goal</h2>')
    expect(html).toContain('<li><strong>Title</strong> — large</li>')
    expect(html).toContain('<code>code</code>')
    expect(html).toContain('<ol>')
  })

  it('keeps single newlines as line breaks', () => {
    expect(renderTaskMarkdown('first\nsecond')).toBe('<p>first<br>second</p>\n')
  })

  it('shows raw HTML as text', () => {
    const html = renderTaskMarkdown('<img src=x onerror=alert(1)>\n\nhi <script>alert(1)</script>')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('<script')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })

  it('keeps only http(s) and mailto links, opening in a new tab', () => {
    expect(renderTaskMarkdown('[x](javascript:alert(1))')).toBe('<p>x</p>\n')
    expect(renderTaskMarkdown('[x](/relative)')).toBe('<p>x</p>\n')
    const html = renderTaskMarkdown('[site](https://example.com "a \\"b\\"")')
    expect(html).toContain('href="https://example.com"')
    expect(html).toContain('title="a &quot;b&quot;"')
    expect(html).toContain('rel="noopener noreferrer nofollow"')
    expect(renderTaskMarkdown('https://example.com/x')).toContain('<a href="https://example.com/x"')
  })

  it('renders only the task’s own images', () => {
    const own = renderTaskMarkdown('![shot](/api/tasks/images/abcdef12-3456)')
    expect(own).toContain('<img src="/api/tasks/images/abcdef12-3456" alt="shot"')
    expect(own).toContain('data-testid="task-image-abcdef12-3456"')
    const other = renderTaskMarkdown('![tracker](https://evil.example/pixel.png)')
    expect(other).not.toContain('<img')
    expect(other).toContain('tracker')
  })

  it('shows mentions as chips with the current name', () => {
    const html = renderTaskMarkdown('For @[Old name](user:u1) and **@[Gone](user:u2)**', [
      { userId: 'u1', name: 'New <name>' },
    ])
    expect(html).toContain('data-testid="mention-chip">@New &lt;name&gt;</span>')
    expect(html).toContain('>@Gone</span>')
    expect(html).not.toContain('user:u1')
  })
})
