import { table } from '../config';
import { many } from '../db/helpers';
import { friendLinkAvatar } from './friend-links';

/**
 * 朋友圈（订阅）聚合。
 *
 * 原主题 friends.php 的逻辑是：把每条友链当成一个好友，抓它自己的 RSS，
 * 每人取最新 3 篇文章，卡片按「该好友最新一篇的时间」倒序排列。
 *
 * Utterlog 已经有同一套数据了：后台「友链」里的 rss_url 会自动镜像成
 * rss_subscriptions 订阅，定时任务把文章抓进 feed_items。所以这里不再
 * 重复实现一套抓取器，而是按订阅源分组读现成的 feed_items：
 *
 *   - 一个订阅源 = 一个好友卡片
 *   - 该订阅的 feed_items（按 pub_date 倒序，取前 3 篇）= 好友的动态
 *   - 卡片顺序 = 该好友最新一篇的时间倒序（与原版 usort 一致）
 *
 * 好友的昵称 / 简介 / 头像优先取 links 表（人工填的），订阅表里的
 * site_name / site_avatar 作为兜底。
 */

export type FriendFeedPost = {
  title: string;
  link: string;
  description: string;
  pubDate: number;
};

export type FriendFeedFriend = {
  id: number;
  name: string;
  url: string;
  avatar: string;
  desc: string;
  /** 友链分类；「已失效」的分类会被过滤掉。 */
  group: string;
  posts: FriendFeedPost[];
};

export type FriendsFeedResult = {
  friends: FriendFeedFriend[];
  /** 朋友圈卡片总数（有订阅源的友链数）。 */
  total: number;
  /** 抓到过文章的订阅源数。 */
  withPosts: number;
};

/** 每人最多显示几篇动态，与原版 _friends_parseFeed($body, 3) 一致。 */
const POSTS_PER_FRIEND = 3;

/**
 * 动态摘要截断长度。
 *
 * RSS 的 description 平均 209 字、最长 503 字，全量下发会让朋友圈页的
 * 注水载荷占到整页四成以上。但卡片本来就是「一行摘要」的定位，正文要点
 * 原文链接，所以截断到 80 字不影响可读性。
 */
const DESCRIPTION_LIMIT = 80;

const HTML_ENTITIES: Record<string, string> = {
  '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'",
  '&apos;': "'", '&nbsp;': ' ', '&hellip;': '…', '&mdash;': '—', '&ndash;': '–',
};

/**
 * 去掉 HTML 标签并还原常见实体。
 *
 * RSS 的 description 基本都是一段 HTML（`<p>…</p>` 之类）。而朋友圈卡片
 * 是**按纯文本渲染**的（React 会把标签转义成字面量），所以不剥掉的话，
 * 访客看到的是一串「<p>最近一个半月…</p>」的源码；剥掉之后既好看，
 * 载荷也小得多（转义后的尖括号一个就要 6 个字节）。
 */
function stripHtml(text: string) {
  const withoutTags = text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, (entity) => HTML_ENTITIES[entity.toLowerCase()] ?? ' ');
  return withoutTags.replace(/\s+/g, ' ').trim();
}

/** 截断动态摘要；顺带把空白压成单空格，省下的是实打实的载荷字节。 */
function truncateDescription(text: string) {
  const collapsed = stripHtml(text);
  if (collapsed.length <= DESCRIPTION_LIMIT) return collapsed;
  return collapsed.slice(0, DESCRIPTION_LIMIT).trimEnd() + '…';
}

type FriendRow = {
  subscription_id: number;
  site_url: string;
  site_name: string;
  site_avatar: string;
  link_name: string;
  link_desc: string;
  link_logo: string;
  link_email: string;
  link_icon: string;
  link_group: string;
  post_title: string;
  post_link: string;
  post_desc: string;
  post_pub_date: number;
  post_id: number;
};

export async function friendsFeed(): Promise<FriendsFeedResult> {
  const rows = await many<FriendRow>(
    `select rs.id as subscription_id,
            coalesce(rs.site_url, '') as site_url,
            coalesce(rs.site_name, '') as site_name,
            coalesce(rs.site_avatar, '') as site_avatar,
            coalesce(l.name, '') as link_name,
            coalesce(l.description, '') as link_desc,
            coalesce(l.logo, '') as link_logo,
            coalesce(l.email, '') as link_email,
            coalesce(l.icon_url, '') as link_icon,
            coalesce(l.group_name, '') as link_group,
            coalesce(p.title, '') as post_title,
            coalesce(p.link, '') as post_link,
            coalesce(p.description, '') as post_desc,
            coalesce(p.pub_date, 0) as post_pub_date,
            coalesce(p.id, 0) as post_id
       from ${table('rss_subscriptions')} rs
       left join ${table('links')} l on coalesce(l.url, '') = rs.site_url
       left join lateral (
            select fi.id, fi.title, fi.link, fi.description, fi.pub_date
              from ${table('feed_items')} fi
             where fi.subscription_id = rs.id
             order by fi.pub_date desc, fi.id desc
             limit ${POSTS_PER_FRIEND}
       ) p on true
      where rs.user_id = 1
      -- 卡片顺序：按该好友最新一篇的时间倒序（同原版 usort）；
      -- 组内再按时间倒序排文章 —— 外层 ORDER BY 会盖掉 lateral 内部的顺序，
      -- 不在这里补一条的话，好友卡片里的动态顺序就是随机的。
      order by (select max(fi.pub_date) from ${table('feed_items')} fi
                 where fi.subscription_id = rs.id) desc nulls last,
               rs.id asc,
               p.pub_date desc,
               p.id desc`,
  ).catch(() => [] as FriendRow[]);

  const groups = new Map<number, FriendFeedFriend>();
  for (const row of rows) {
    const key = Number(row.subscription_id);
    let friend = groups.get(key);
    if (!friend) {
      const avatar = String(row.link_logo || '').trim()
        || String(row.site_avatar || '').trim()
        || friendLinkAvatar({ email: row.link_email, logo: '', iconUrl: row.link_icon }, 128);
      friend = {
        id: key,
        name: String(row.link_name || row.site_name || '好友').trim(),
        url: String(row.site_url || '').trim(),
        avatar,
        desc: String(row.link_desc || '').trim().slice(0, 40),
        group: String(row.link_group || '').trim(),
        posts: [],
      };
      groups.set(key, friend);
    }
    const title = String(row.post_title || '').trim();
    if (!title || friend.posts.length >= POSTS_PER_FRIEND) continue;
    friend.posts.push({
      title,
      link: String(row.post_link || '').trim(),
      description: truncateDescription(String(row.post_desc || '').trim()),
      pubDate: Number(row.post_pub_date || 0),
    });
  }

  // 组内文章按时间倒序（最新在前）。SQL 的 ORDER BY 已经排过一次，
  // 这里再排一遍是兜底 —— 排序是这份数据的核心契约，不能只靠数据库。
  for (const friend of groups.values()) {
    friend.posts.sort((a, b) => b.pubDate - a.pubDate);
  }

  const friends = Array.from(groups.values()).filter((friend) => {
    if (!friend.url) return false;
    // 「已失效」分类的友链不参与动态展示 —— 原版 friends.php 也是按
    // sort 字段这样过滤的（'已失效' 分类的友链不再参与动态抓取）。
    return !isDeadGroup(friend.group);
  });

  // 卡片顺序：该好友最新一篇动态的时间倒序（与原版 usort 一致）；
  // 没有动态的排在最后。
  friends.sort((a, b) => {
    const aTime = a.posts.length ? a.posts[0].pubDate : 0;
    const bTime = b.posts.length ? b.posts[0].pubDate : 0;
    if (aTime !== bTime) return bTime - aTime;
    return a.id - b.id;
  });

  return {
    friends,
    total: friends.length,
    withPosts: friends.filter((friend) => friend.posts.length > 0).length,
  };
}

/** 判断友链是否落在「已失效」分类里。 */
function isDeadGroup(groupName: string) {
  return String(groupName || '').includes('已失效');
}
