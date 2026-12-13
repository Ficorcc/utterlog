'use client';

import CommentList, { type CommentListProps } from '@/components/blog/CommentList';

/**
 * 蔚蓝主题的评论列表 —— 共享实现 + 主题自己的口味。
 *
 * 蔚蓝的三个偏好：方形头像、评论随滚动逐条显现、楼层号写成 '#3'。
 * 其余（AI 徽标、裸 URL 可点、属地、楼层级联等）都走共享实现，
 * 不再各写一份。
 */
export default function AzureCommentList(props: CommentListProps) {
  return <CommentList {...props} avatarShape="square" revealOnScroll floorStyle="hash" />;
}
