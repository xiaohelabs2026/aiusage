import { EMPTY_CURSOR, type FileCursor, type FileCursorStore } from '@/lib/fileCursor'

export interface ScanTarget {
  filePath: string
  mtimeSec: number
  sizeBytes: number
}

export interface ScanPlan {
  file: ScanTarget
  /** 这一轮从哪儿接着读 */
  cursor: FileCursor
}

/**
 * 决定这一轮该读哪些文件、各自从哪个字节读起。
 *
 * Claude 和 Codex 的用量采集在这件事上规则完全一致，抽出来共用一份，顺便让
 * 三条容易出错的分支能被单独测到：
 *
 *   1. 没长新字节的文件整个跳过——连 open 都不做。这是全部收益的来源：不这么做
 *      每轮要重读几十 MB，而其中大头是早就不活跃的旧会话，只因它的 mtime
 *      永远大于事件游标而被无休止地重读。
 *   2. 头一次见到、且 mtime 早于冷线的文件，直接把游标记在末尾，不读。否则
 *      启用增量的第一轮要把全部历史重跑一遍——积累久了就是上 GB、几百个文件。
 *      这些文件按老规矩本来也是被 mtime 过滤掉的，行为没变。
 *   3. 文件比游标还短说明被截断或换了个同名文件，游标作废，从头再来。续读只会
 *      读出一堆错位的垃圾，而且不报错。
 */
export function planTailScan(
  files: ScanTarget[],
  cursors: FileCursorStore,
  coldBeforeMtime: number,
): ScanPlan[] {
  cursors.prune(files.map((f) => f.filePath))

  const plans: ScanPlan[] = []
  for (const file of files) {
    const stored = cursors.read(file.filePath)
    const cursor = stored !== null && stored.offset > file.sizeBytes ? EMPTY_CURSOR : stored

    if (cursor === null) {
      if (file.mtimeSec <= coldBeforeMtime) {
        cursors.write(file.filePath, { ...EMPTY_CURSOR, offset: file.sizeBytes })
        continue
      }
      plans.push({ file, cursor: EMPTY_CURSOR })
      continue
    }

    if (cursor.offset === file.sizeBytes) continue
    plans.push({ file, cursor })
  }
  return plans
}

/** 读完一段之后该记下的新游标。restarted 说明这一趟是从 0 重读的，行号也得跟着归零。 */
export function advanceCursor(
  cursor: FileCursor,
  read: { offset: number; lines: number; restarted: boolean },
  context = cursor.context,
): FileCursor {
  return {
    offset: read.offset,
    lineIndex: (read.restarted ? 0 : cursor.lineIndex) + read.lines,
    context,
  }
}
