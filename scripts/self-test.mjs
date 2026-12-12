#!/usr/bin/env node
// 离线自测：临时目录生成夹具，验证生成、窄口径统计的反例、去重、冲突、幂等与链接。
// 不碰真实 cards/ 与 records.csv，也不伪造已审记录。
import { mkdirSync, writeFileSync, readdirSync, readFileSync, existsSync } from 'node:fs'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { parseCard, parseRecords, build, render } from './index.mjs'

let pass = 0
const check = (name, fn) => {
  try { fn(); console.log(`ok   ${name}`); pass++ }
  catch (e) { console.error(`FAIL ${name}\n     ${e.message}`); process.exitCode = 1 }
}
const eq = (a, b, msg) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg}：期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}`) }
const mustThrow = (fn, msg) => { try { fn() } catch { return } throw new Error(`应拒绝：${msg}`) }

const HEADER = 'card,person,kind,evidence,reviewed\n'
const card = (id, title, author, authorKind, origin) =>
  `编号：${id}\n标题：${title}\n作者：${author}\n作者类型：${authorKind}\n关键词：甲、乙\n来源级别：合成示例，待验证\n作者自述先想到：${origin}\n\n正文\n`

const fixture = (csv = HEADER) => {
  const root = mkdtempSync(join(tmpdir(), 'co-'))
  mkdirSync(join(root, 'cards'))
  writeFileSync(join(root, 'cards', 'A.md'), card('C01', '甲场景', '张三', '真实', '是'))
  writeFileSync(join(root, 'cards', 'B.md'), card('C02', '乙场景', '李四', '真实', '不确定'))
  writeFileSync(join(root, 'cards', 'C.md'), card('C03', '丙场景', '示例组（合成）', '合成', '不确定'))
  writeFileSync(join(root, 'records.csv'), csv)
  writeFileSync(join(root, 'README.md'), '前\n<!-- generated:start -->\n旧\n<!-- generated:end -->\n后\n')
  return root
}
const realFixture = () => {
  const root = fixture(HEADER
    + 'A.md,张三,原文自述先想到,#11,是\n'
    + 'A.md,李四,看后补充,#11,是\n'
    + 'B.md,李四,看后反例,#21,是\n')
  return root
}

check('解析卡片头字段（含编号与作者类型）', () => {
  const c = parseCard('A.md', card('C01', '甲场景', '张三', '真实', '是'))
  eq([c.id, c.title, c.author, c.authorKind, c.origin], ['C01', '甲场景', '张三', '真实', '是'], '字段')
})

check('缺字段或非法编号即报错，不补默认值', () => {
  mustThrow(() => parseCard('X.md', '标题：只有标题\n'), '缺编号等字段')
  mustThrow(() => parseCard('X.md', card('C1', '甲', '张三', '真实', '是')), '编号格式')
  mustThrow(() => parseCard('X.md', card('C01', '甲', '张三', '示例', '是')), '作者类型')
})

check('反例一：缺可回查依据的记录不进正式数，进待复核', () => {
  const root = fixture(HEADER + 'A.md,张三,原文自述先想到,,是\n')
  const { stats, pending } = render(root)
  eq(stats.own, 0, '正式先想到')
  eq(stats.people, 0, '正式去重人数')
  eq(stats.excluded, 1, '未计数')
  if (!pending.some((p) => p.includes('缺可回查依据'))) throw new Error(`待复核未列出缺依据：${pending}`)
})

check('反例二：未审（reviewed=否）的记录不进正式数', () => {
  const root = fixture(HEADER + 'A.md,张三,原文自述先想到,#11,否\n')
  const { stats, pending } = render(root)
  eq(stats.own, 0, '正式先想到')
  eq(stats.excluded, 1, '未计数')
  if (!pending.some((p) => p.includes('尚未审定'))) throw new Error(`待复核未列出未审：${pending}`)
})

check('反例三：自述「否」与记录「是」冲突，两边都不计并待复核', () => {
  const root = fixture(HEADER + 'B.md,李四,原文自述先想到,#12,是\n')
  const { stats, pending } = render(root)
  eq(stats.own, 0, '正式先想到')
  if (!pending.some((p) => p.includes('C02') && p.includes('须人工核对')))
    throw new Error(`待复核未列出冲突：${pending}`)
})

check('反例四：合成作者不产生正式人数，零真实记录即 0', () => {
  const root = fixture(HEADER + 'C.md,示例组（合成）,看后支持,#31,是\n')
  const { stats, pending } = render(root)
  eq(stats.people, 0, '正式去重人数')
  eq(stats.cards, 3, '卡片数仍计入')
  if (!pending.some((p) => p.includes('合成示例'))) throw new Error(`待复核未列出合成：${pending}`)
})

check('有效记录：已审且有依据才计数，一人跨卡只算一次', () => {
  const root = realFixture()
  const { stats, pending } = render(root)
  eq(stats.own, 1, '正式先想到人数')
  eq([stats.support, stats.add, stats.counter], [0, 1, 1], '看后各条数')
  // 张三、李四；李四在两张卡出现只算 1 人
  eq(stats.people, 2, '正式去重人数')
  eq(stats.excluded, 0, '未计数')
  eq(pending, [], '不应有待复核')
})

check('评论里自称“早就想到”不改进先想到人数', () => {
  const root = fixture(HEADER
    + 'A.md,张三,原文自述先想到,#11,是\n'
    + 'B.md,李四,看后支持,#21,是\n')
  const { stats } = render(root)
  eq(stats.own, 1, '先想到人数')
  eq(stats.people, 2, '去重人数')
})

check('自述「是」但无对应有效记录 → 待复核，不计先想到', () => {
  const root = fixture(HEADER + 'A.md,李四,看后支持,#11,是\n')
  const { stats, pending } = render(root)
  eq(stats.own, 0, '先想到')
  if (!pending.some((p) => p.includes('C01'))) throw new Error(`待复核未列出：${pending}`)
})

check('自述行不能记在别人名下；重复行、未知卡、坏列被拒绝', () => {
  const cards = [parseCard('A.md', card('C01', '甲', '张三', '真实', '是'))]
  mustThrow(() => parseRecords(HEADER + 'A.md,李四,原文自述先想到,#1,是\n', cards), '他人自述')
  mustThrow(() => parseRecords(HEADER + 'A.md,张三,看后支持,#1,是\nA.md,张三,看后支持,#1,是\n', cards), '重复行')
  mustThrow(() => parseRecords(HEADER + 'Z.md,张三,看后支持,#1,是\n', cards), '未知卡')
  mustThrow(() => parseRecords('card,person,kind,evidence\nA.md,张三,看后支持,#1\n', cards), '缺 reviewed 列')
  mustThrow(() => parseRecords(HEADER + 'A.md,张三,看后支持,#1,也许\n', cards), '非法 reviewed')
})

check('编号重复被拒绝', () => {
  const a = parseCard('A.md', card('C01', '甲', '张三', '真实', '是'))
  const b = parseCard('B.md', card('C01', '乙', '李四', '真实', '否'))
  mustThrow(() => build([a, b], []), '重复编号')
})

check('反例五（W7）：evidence 无法回查，即便 reviewed=是 也不计数', () => {
  const root = fixture(HEADER + 'A.md,张三,原文自述先想到,无法回查,是\n')
  const { stats, pending } = render(root)
  eq([stats.people, stats.own, stats.support, stats.excluded], [0, 0, 0, 1], '正式数与未计数')
  if (!pending.some((p) => p.includes('格式不符'))) throw new Error(`待复核未列出格式不符：${pending}`)
})

check('有效 Issue 引用与评论引用均可计数', () => {
  const root = fixture(HEADER
    + 'A.md,张三,原文自述先想到,#12,是\n'
    + 'A.md,李四,看后支持,#12#issuecomment-123,是\n')
  const { stats, pending } = render(root)
  eq([stats.own, stats.people, stats.support, stats.excluded], [1, 2, 1, 0], '正式数')
  eq(pending, [], '不应有待复核')
})

check('负例：数字夹带文字、裸评论、外库链接、#0 都只进待复核', () => {
  const bad = ['#12 见评论', '12', '#12#issuecomment-', '#issuecomment-123', 'ai-commons#12',
    'https://github.com/seldoms/ai-commons/issues/12', '#0', '#012', '#-3']
  for (const evidence of bad) {
    const root = fixture(HEADER + `A.md,张三,原文自述先想到,${evidence},是\n`)
    const { stats, pending } = render(root)
    eq([stats.people, stats.own, stats.support, stats.excluded], [0, 0, 0, 1], `「${evidence}」不得计数`)
    if (!pending.some((p) => p.includes('格式不符'))) throw new Error(`「${evidence}」未进待复核：${pending}`)
  }
})

check('重建幂等：连跑两次 INDEX 与统计一致', () => {
  const root = realFixture()
  const first = render(root)
  writeFileSync(join(root, 'INDEX.md'), first.index)
  writeFileSync(join(root, 'README.md'), first.readme)
  const second = render(root)
  eq(second.index, first.index, 'INDEX')
  eq(second.readme, first.readme, 'README 统计区')
})

check('只替换标记区，标记外文字不动；缺标记报错', () => {
  const root = realFixture()
  const { readme } = render(root)
  if (!readme.startsWith('前\n') || !readme.endsWith('后\n')) throw new Error('标记外内容被改动')
  writeFileSync(join(root, 'README.md'), '# 无标记\n')
  mustThrow(() => render(root), '缺 generated 标记')
})

check('真实数据：窄口径零伪造，正式人数为 0 且 --check 一致', () => {
  const root = process.cwd()
  const { stats, index } = render(root)
  if (stats.cards < 1) throw new Error('真实数据没有卡片')
  eq([stats.people, stats.own, stats.counted], [0, 0, 0], '真实数据正式数')
  if (!index.includes('C01') || !index.includes('C02')) throw new Error('索引缺稳定编号')
  if (readdirSync(root).some((f) => f.startsWith('co-'))) throw new Error('夹具写入了真实目录')
})

check('相对链接与卡片编号引用均可解析', () => {
  const root = process.cwd()
  const broken = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.git') continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) { walk(full); continue }
      if (!/\.mdx?$/.test(entry.name)) continue
      const text = readFileSync(full, 'utf8')
      for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
        if (/^(https?:|mailto:|#)/.test(target)) continue
        const [path, frag] = target.split('#')
        const abs = join(dirname(full), path)
        if (!existsSync(abs)) { broken.push(`${full} → ${target}`); continue }
        if (frag && /\.md$/.test(path) && !readFileSync(abs, 'utf8').match(new RegExp(`^#{1,6}\\s+${frag}`, 'm')))
          broken.push(`${full} → ${target}（锚点缺失）`)
      }
      for (const [, id] of text.matchAll(/(C\d{2})/g)) {
        if (!existsSync(join(root, 'cards')) || !readdirSync(join(root, 'cards')).some((f) => readFileSync(join(root, 'cards', f), 'utf8').includes(`编号：${id}`)))
          broken.push(`${full} 引用了不存在的卡片编号 ${id}`)
      }
    }
  }
  walk(root)
  if (broken.length) throw new Error(broken.join('\n     '))
})

console.log(`\n${pass} 项通过${process.exitCode ? '，存在失败' : ''}`)
