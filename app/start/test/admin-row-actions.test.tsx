import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  RowAction,
  RowActionGroup,
  RowActions,
  rowActionPresets,
} from '../../admin/src/components/ui/row-actions';

/**
 * 后台表格行的操作按钮。
 *
 * 以前是 130 处各写各的：同一个「删除」在不同页面红色深浅不一样，同一个
 * 「隐藏」有的用 warning 有的用默认色。收口到 RowAction 之后，这里断言的是
 * **渲染出来的结果**：按钮真的带上了该带的语义色与无障碍标签。
 */

function render(node: React.ReactElement) {
  return renderToStaticMarkup(node);
}

describe('行内操作按钮的渲染', () => {
  test('删除类操作渲染出破坏性语义色', () => {
    const html = render(
      <RowAction icon={rowActionPresets.delete.icon} title="删除" tone={rowActionPresets.delete.tone} />,
    );
    expect(html).toContain('hover:text-destructive');
    expect(html).toContain('hover:bg-destructive/10');
    // 普通操作不带破坏性色
    expect(html).not.toContain('hover:text-emerald-600');
  });

  test('编辑类操作是中性色', () => {
    const html = render(
      <RowAction icon={rowActionPresets.edit.icon} title="编辑" tone={rowActionPresets.edit.tone} />,
    );
    expect(html).toContain('hover:text-foreground');
    expect(html).not.toContain('hover:text-destructive');
  });

  test('删除图标确实是回收站，不是别的图标', () => {
    const html = render(
      <RowAction icon={rowActionPresets.delete.icon} title="删除" tone={rowActionPresets.delete.tone} />,
    );
    expect(html).toContain('lucide-trash');
  });

  test('已激活的操作常驻语义色，不用 hover 才看得见', () => {
    const html = render(
      <RowAction icon={rowActionPresets.feature.icon} title="精选" tone={rowActionPresets.feature.tone} active />,
    );
    expect(html).toContain('text-amber-600');
    // 激活态是常驻色，不再挂 hover 色
    expect(html).not.toContain('hover:text-amber-600');
  });

  test('纯图标按钮也带 title 与 aria-label', () => {
    const html = render(
      <RowAction icon={rowActionPresets.hide.icon} title="隐藏" tone={rowActionPresets.hide.tone} />,
    );
    expect(html).toContain('title="隐藏"');
    expect(html).toContain('aria-label="隐藏"');
  });

  test('按钮默认是 type=button，点它不会误触发表单提交', () => {
    const html = render(
      <RowAction icon={rowActionPresets.edit.icon} title="编辑" tone={rowActionPresets.edit.tone} />,
    );
    expect(html).toContain('type="button"');
  });

  test('禁用与加载态真的会禁用按钮', () => {
    const disabled = render(
      <RowAction icon={rowActionPresets.edit.icon} title="编辑" tone={rowActionPresets.edit.tone} disabled />,
    );
    expect(disabled).toContain('disabled');
    const loading = render(
      <RowAction icon={rowActionPresets.edit.icon} title="编辑" tone={rowActionPresets.edit.tone} loading />,
    );
    expect(loading).toContain('disabled');
    expect(loading).toContain('animate-spin');
  });
});

describe('行内操作按钮的预设', () => {
  test('删除固定是 danger，编辑固定是中性色', () => {
    expect(rowActionPresets.delete.tone).toBe('danger');
    expect(rowActionPresets.edit.tone).toBe('default');
  });

  test('编辑 + 删除的组合里，删除那个才是破坏性色', () => {
    const html = render(<RowActions onEdit={() => {}} onDelete={() => {}} />);
    // 两个按钮：编辑中性、删除危险
    expect(html).toContain('title="编辑"');
    expect(html).toContain('title="删除"');
    expect(html).toContain('hover:text-destructive');
  });
});

describe('行内操作按钮的容器', () => {
  test('默认右对齐', () => {
    const html = render(
      <RowActionGroup>
        <RowAction icon={rowActionPresets.edit.icon} title="编辑" tone={rowActionPresets.edit.tone} />
      </RowActionGroup>,
    );
    expect(html).toContain('justify-end');
  });

  test('悬停显形时，键盘聚焦与触摸屏也要看得见', () => {
    const html = render(
      <RowActionGroup revealOnHover>
        <RowAction icon={rowActionPresets.edit.icon} title="编辑" tone={rowActionPresets.edit.tone} />
      </RowActionGroup>,
    );
    expect(html).toContain('group-hover:opacity-100');
    expect(html).toContain('group-focus-within:opacity-100');
    expect(html).toContain('[@media(hover:none)]:opacity-100');
  });
});
