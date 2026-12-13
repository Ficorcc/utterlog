'use client';

/**
 * 蔚蓝主题的文章导航 —— 直接用共享实现。
 *
 * 蔚蓝原来有一份自己的副本，比共享版旧：切换「友链更新」时不会重新取数，
 * tab 的计数与禁用判断也只认 items.length。共享版已经把这些补上，
 * 而且两边的 className 完全一致（蔚蓝主题的 .post-related-card* 样式照常生效），
 * 所以这里不再保留副本。
 */
export { default } from '@/components/blog/PostNavigation';
