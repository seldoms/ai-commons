#!/usr/bin/env node
// 从 cards/*.md 与 records.csv 生成 INDEX.md，并刷新 README.md 里 generated 标记之间的统计区。
// 口径：正式统计只计「已审 + 有可回查依据 + 字段有效 + 非冲突 + 非合成」。缺证据、格式不符、未审、冲突只列待复核。
// evidence 只认仓库内可定位引用：#12（Issue）或 #12#issuecomment-123（评论），全字符串匹配、正整数。
// 脚本离线运行，不查远端；Issue 是否真的存在、是否足以佐证仍由维护者人工核对。
// 用法：node scripts/index.mjs [--check]
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const KINDS = ['原文自述先想到', '看后支持', '看后补充', '看后反例', '看后未表态']
const ORIGIN = ['是', '否', '不确定']
const AUTHOR_KIND = ['真实', '合成']
const REVIEWED = ['是', '否']
const EVIDENCE = /^#([1-9]\d*)(?:#issuecomment-([1-9]\d*))?$/

export const isEvidenceRef = (value) => EVIDENCE.test(value)

export function parseCard (file, text) {
  const head = text.split(/\n\s*\n/, 1)[0]
  const get = (k) => (head.match(new RegExp(`^${k}[：:]\\s*(.+)$`, 'm')) ?? [])[1]?.trim() ?? ''
  const card = {
    file,
    id: get('编号'),
    title: get('标题'),
    author: get('作者'),
    authorKind: get('作者类型'),
    keywords: get('关键词').split(/[、,，]/).map((s) => s.trim()).filter(Boolean),
    source: get('来源级别'),
    origin: get('作者自述先想到')
  }
  const bad = []
  for (const k of ['id', 'title', 'author', 'authorKind', 'source']) if (!card[k]) bad.push(k)
  if (!/^[A-Z]\d{2}$/.test(card.id)) bad.push('编号(须如 C01)')
  if (!AUTHOR_KIND.includes(card.authorKind)) bad.push('作者类型(真实/合成)')
  if (!card.keywords.length) bad.push('keywords')
  if (!ORIGIN.includes(card.origin)) bad.push('作者自述先想到')
  if (bad.length) throw new Error(`${file} 字段不合格：${bad.join('、')}`)
  return card
}

export function parseRecords (csv, cards) {
  const rows = csv.split(/\r?\n/).filter((l) => l.trim())
  if ((rows.shift() ?? '').replace(/\s/g, '') !== 'card,person,kind,evidence,reviewed')
    throw new Error('records.csv 表头必须是 card,person,kind,evidence,reviewed')
  const byFile = new Map(cards.map((c) => [c.file, c]))
  const seen = new Set()
  return rows.map((raw, i) => {
    const line = i + 2
    const cells = raw.split(',')
    if (cells.length !== 5) throw new Error(`records.csv:${line} 应为 5 列，实际 ${cells.length}`)
    const [card, person, kind, evidence, reviewed] = cells.map((s) => s.trim())
    const c = byFile.get(card)
    if (!c) throw new Error(`records.csv:${line} 指向不存在的卡 ${card}`)
    if (!person) throw new Error(`records.csv:${line} 缺人名别名`)
    if (!KINDS.includes(kind)) throw new Error(`records.csv:${line} kind 须为 ${KINDS.join('/')}`)
    if (!REVIEWED.includes(reviewed)) throw new Error(`records.csv:${line} reviewed 须为 是/否`)
    const key = `${card}|${person}`
    if (seen.has(key)) throw new Error(`records.csv:${line} 同一人同一卡重复记录`)
    seen.add(key)
    if (kind === '原文自述先想到' && person !== c.author)
      throw new Error(`records.csv:${line} 先想到只能记在卡片作者名下`)
    return { card, person, kind, evidence, reviewed, line }
  })
}

export function build (cards, records) {
  const byId = new Map(cards.map((c) => [c.id, c]))
  const byFile = new Map(cards.map((c) => [c.file, c]))
  const ids = new Set()
  for (const c of cards) {
    if (ids.has(c.id)) throw new Error(`编号重复：${c.id}`)
    ids.add(c.id)
  }

  // 每条记录先判它能不能进正式数；不能进的原因单列，不悄悄丢。
  const reasons = new Map()
  const conflict = {}
  const flag = (msg) => { conflict[msg] = true }
  const why = (r, msg) => { reasons.set(r, msg) }
  for (const r of records) {
    const c = byFile.get(r.card)
    if (!r.evidence) why(r, '缺可回查依据（evidence 为空）')
    else if (!isEvidenceRef(r.evidence)) why(r, `可回查依据格式不符（须 #12 或 #12#issuecomment-123，实际为「${r.evidence}」）`)
    else if (r.reviewed !== '是') why(r, '尚未审定（reviewed=否）')
    else if (c.authorKind === '合成') why(r, '卡片作者为合成示例，不构成真实提出者')
  }

  // 作者自述与记录必须一致：自述「是」须有已审自述行；自述「否/不确定」不得出现自述「是」行。
  for (const c of cards) {
    const own = records.filter((r) => r.card === c.file && r.kind === '原文自述先想到')
    if (c.origin === '是') {
      if (!own.length) flag(`${c.id} 自述先想到=是，但 records.csv 无对应已审记录`)
      else if (own.some((r) => r.reviewed !== '是')) flag(`${c.id} 自述先想到记录尚未审定`)
    } else if (own.length) {
      flag(`${c.id} 自述先想到=${c.origin}，但记录出现「是」，须人工核对后再计`)
      for (const r of own) why(r, '与作者自述冲突')
    }
    if (c.authorKind === '合成' && (own.length || c.origin === '是'))
      flag(`${c.id} 合成示例不得声称本人先想到`)
  }

  for (const [r, msg] of reasons) flag(`${r.card}:${r.line} ${msg}，不计入正式统计`)
  const counted = records.filter((r) => !reasons.has(r))
  const formalPeople = new Set(counted.map((r) => r.person))
  const ownPeople = new Set(counted.filter((r) => r.kind === '原文自述先想到').map((r) => r.person))
  const n = (k) => counted.filter((r) => r.kind === k).length

  const stats = {
    cards: cards.length,
    people: formalPeople.size,
    realAuthors: new Set(cards.filter((c) => c.authorKind === '真实').map((c) => c.author)).size,
    own: ownPeople.size,
    support: n('看后支持'),
    add: n('看后补充'),
    counter: n('看后反例'),
    silent: n('看后未表态'),
    counted: counted.length,
    excluded: records.length - counted.length,
    pending: Object.keys(conflict).length
  }

  const order = [...cards].sort((a, b) => a.id.localeCompare(b.id))
  const cardRows = order.map((c) => {
    const ownRow = counted.find((r) => r.card === c.file && r.kind === '原文自述先想到')
    const kinds = [...new Set(counted.filter((r) => r.card === c.file && r.kind !== '原文自述先想到').map((r) => r.kind.replace('看后', '')))]
    return `| ${c.id} | [${c.title}](cards/${c.file}) | ${c.keywords.join('、')} | ${c.authorKind} | ${c.source} | ${ownRow ? '是（已审）' : c.origin === '是' ? '是（待补）' : c.origin} | ${kinds.length ? kinds.join('/') : '—'} |`
  })
  const pending = Object.keys(conflict)
  const index = [
    '<!-- 由 scripts/index.mjs 生成，勿手改；改卡或 records.csv 后重跑 -->',
    '',
    '# 场景索引',
    '',
    `- 卡片：${stats.cards}`,
    `- 正式去重人数：${stats.people}（仅计已审、有可回查依据、非合成、非冲突的记录）`,
    `- 正式「先想到」：${stats.own} 人（只认卡片作者本人自述且已审）`,
    `- 已审看后支持 / 补充 / 反例：${stats.support} / ${stats.add} / ${stats.counter} 条`,
    `- 未计（缺依据、格式不符、未审或合成）：${stats.excluded} 条`,
    `- 待人工复核：${stats.pending}`,
    '',
    '| 编号 | 场景卡 | 关键词 | 作者类型 | 来源级别 | 自述先想到 | 看后态度 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...(cardRows.length ? cardRows : ['| — | （还没有卡片） | | | | | |']),
    '',
    '## 待人工复核',
    '',
    ...(pending.length ? pending.map((c) => `- ${c}`) : ['- 暂无']),
    '',
    '统计口径与更新条件见 [README](README.md#统计口径)。',
    ''
  ].join('\n')
  const statsBlock = [
    '<!-- generated:start -->',
    '| 指标 | 值 |',
    '| --- | --- |',
    `| 场景卡 | ${stats.cards} |`,
    `| 正式去重人数 | ${stats.people} |`,
    `| 正式「先想到」人数 | ${stats.own} |`,
    `| 已审看后支持 / 补充 / 反例（条） | ${stats.support} / ${stats.add} / ${stats.counter} |`,
    `| 未计入记录（缺依据 / 格式不符 / 未审 / 合成） | ${stats.excluded} |`,
    `| 待人工复核 | ${stats.pending} |`,
    '<!-- generated:end -->'
  ].join('\n')
  return { stats, pending, index, statsBlock }
}

export function render (root) {
  const dir = join(root, 'cards')
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.md')).sort() : []
  const cards = files.map((f) => parseCard(f, readFileSync(join(dir, f), 'utf8')))
  const records = parseRecords(readFileSync(join(root, 'records.csv'), 'utf8'), cards)
  const built = build(cards, records)
  const readmePath = join(root, 'README.md')
  const readme = readFileSync(readmePath, 'utf8')
  const mark = /<!-- generated:start -->[\s\S]*?<!-- generated:end -->/
  if (!mark.test(readme)) throw new Error('README.md 缺少 generated 标记')
  return { ...built, readme: readme.replace(mark, built.statsBlock) }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { index, readme, stats, pending } = render(ROOT)
  const indexPath = join(ROOT, 'INDEX.md')
  const readmePath = join(ROOT, 'README.md')
  const indexOld = existsSync(indexPath) ? readFileSync(indexPath, 'utf8') : ''
  const readmeOld = readFileSync(readmePath, 'utf8')
  if (process.argv.includes('--check')) {
    const drift = indexOld !== index || readmeOld !== readme
    console.log(drift ? '索引或统计已过期' : '索引与统计是最新的')
    process.exit(drift ? 1 : 0)
  }
  writeFileSync(indexPath, index)
  writeFileSync(readmePath, readme)
  console.log(`已重建 INDEX：${stats.cards} 卡、正式去重 ${stats.people} 人、未计 ${stats.excluded} 条、待复核 ${pending.length}`)
}
