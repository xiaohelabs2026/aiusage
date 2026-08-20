/**
 * 数据访问层的统一出口。
 *
 * 原来是一个 700 行的 db.ts，六个领域（快照 / 用量事件 / 代码改动 / 简报 /
 * 订阅 / 键值）混在一起：改订阅要在一堆 SQL 里翻页找位置，加一张表就更长一截。
 * 拆成按表分文件后，每个文件只管自己那张表的读写。
 *
 * 这个 barrel 存在的唯一目的是保持 `@/lib/db` 这个导入路径不变——
 * 二十多处调用方不必跟着改，拆分本身就不会引入行为差异。
 */
export * from '@/lib/db/briefings'
export * from '@/lib/db/codeEdits'
export * from '@/lib/db/connection'
export * from '@/lib/db/events'
export * from '@/lib/db/fileCursors'
export * from '@/lib/db/meta'
export * from '@/lib/db/snapshots'
export * from '@/lib/db/subscriptions'
