'use client';

import TableOfContents, { type TableOfContentsProps, type MobileTocContract } from '@/components/blog/TableOfContents';

/**
 * 蔚蓝主题的目录契约。
 *
 * Header 派 `azure:toggle-toc` 开合抽屉，派 `azure:close-toc` 关闭；
 * 目录组件把「这篇文章有没有目录」写进 <html> 的 dataset，
 * 并用 `azure:toc-availability` 事件通知 Header —— Header 据此
 * 决定底栏的目录按钮显不显示。抽屉打开时 <html> 上挂
 * `azure-mobile-toc-open`，主题样式靠它把正文推开。
 *
 * 模块级常量：引用稳定，共享组件的 effect 依赖它不会每次渲染都重跑。
 */
const AZURE_MOBILE_TOC: MobileTocContract = {
  classPrefix: 'azure-mobile-toc',
  rootOpenClass: 'azure-mobile-toc-open',
  availabilityDatasetKey: 'azureTocAvailable',
  availabilityEvent: 'azure:toc-availability',
  toggleEvent: 'azure:toggle-toc',
  closeEvent: 'azure:close-toc',
};

export default function AzureTableOfContents({ variant, ...props }: TableOfContentsProps) {
  return <TableOfContents {...props} variant={variant} mobileDrawer={AZURE_MOBILE_TOC} />;
}
