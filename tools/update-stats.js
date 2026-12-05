#!/usr/bin/env node
/**
 * 抓取 B 站 UP 主（UID 36518358）的数据，写入站点根目录的 stats.json。
 *
 * 为什么要有这个脚本：
 *   浏览器直接请求 api.bilibili.com 会被 CORS 拦；以前站点靠三个公共 CORS 代理
 *   (allorigins / corsproxy.io / codetabs) 转发，这些服务现在经常超时或要 API Key，
 *   结果是首页每次都要白等十几秒，然后数字还是旧的。
 *   改成"服务端定时抓 + 前端读静态 JSON"：零依赖、零等待、稳定性好。
 *
 * 用法：
 *   1) 手动刷新一次：  node tools/update-stats.js
 *   2) 自动刷新：      见 .github/workflows/update-stats.yml（GitHub Actions 每 6 小时一次）
 *
 * 完全不需要任何密钥。
 */

const fs = require('fs');
const path = require('path');

const MID = '36518358';
const OUT = path.join(__dirname, '..', 'stats.json');

// 已知的视频 BV 号（首页视频卡片用）。新增视频时在这里补一行。
const VIDEO_LIST = [
  { bvid: 'BV1Chb8zyEKQ', title: '【1.20.1材质包适配布吉岛】【动态模糊光影】我用的材质包他来了' },
  { bvid: 'BV1VP61BUESV', title: '为了一个动态模糊，让PVP玩家争抢......' },
  { bvid: 'BV1ZpUpB1ECi', title: '夸克网盘快速下载方法（以后下载文件都用夸克）' }
];

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0';

async function getJSON(url, referer) {
  const headers = { 'User-Agent': UA, Accept: 'application/json' };
  if (referer) headers.Referer = referer;
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  const data = await res.json();
  if (data.code !== 0) throw new Error(`bilibili code ${data.code}: ${data.message}`);
  return data.data;
}

async function main() {
  const card = await getJSON(
    `https://api.bilibili.com/x/web-interface/card?mid=${MID}`,
    'https://space.bilibili.com/'
  );

  const stats = {
    mid: MID,
    name: card.card.name,
    sign: card.card.sign,
    level: card.card.level_info ? card.card.level_info.current_level : null,
    face: card.card.face,
    fans: card.follower,
    following: card.card.attention,
    likes: card.like_num,
    videos: card.archive_count,
    updatedAt: new Date().toISOString(),
    videos_detail: []
  };

  for (const v of VIDEO_LIST) {
    try {
      const d = await getJSON(
        `https://api.bilibili.com/x/web-interface/view?bvid=${v.bvid}`,
        'https://www.bilibili.com/'
      );
      stats.videos_detail.push({
        bvid: v.bvid,
        title: d.title,
        play: d.stat.view,
        like: d.stat.like,
        fav: d.stat.favorite,
        duration: d.duration
      });
    } catch (e) {
      console.warn(`[warn] ${v.bvid} 抓取失败: ${e.message}`);
      stats.videos_detail.push({
        bvid: v.bvid,
        title: v.title,
        play: 0,
        like: 0,
        fav: 0,
        duration: 0
      });
    }
  }

  fs.writeFileSync(OUT, JSON.stringify(stats, null, 2) + '\n', 'utf8');
  console.log(`[ok] 已写入 ${OUT}`);
  console.log(
    `     粉丝 ${stats.fans} / 关注 ${stats.following} / 获赞 ${stats.likes} / 投稿 ${stats.videos}`
  );
}

main().catch((e) => {
  console.error('[fail]', e.message);
  process.exitCode = 1;
});
