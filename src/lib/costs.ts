import type { TokenGroupRow } from '@/lib/db'
import { eventCostUsd, rateForModel } from '@/lib/pricing'
import type { ToolId } from '@/lib/types'

export interface TokenTotals {
  inputTokens: number
  cacheWriteTokens: number
  cacheReadTokens: number
  outputTokens: number
}

export interface ModelCost {
  model: string
  tool: ToolId
  costUsd: number
  estimated: boolean
  tokens: TokenTotals
}

export interface ProjectCost {
  project: string
  costUsd: number
  tokens: TokenTotals
  models: ModelCost[]
}

export interface CostRollup {
  totalUsd: number
  projects: ProjectCost[]
}

const zeroTokens = (): TokenTotals => ({
  inputTokens: 0,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
  outputTokens: 0,
})

const addTokens = (into: TokenTotals, g: TokenGroupRow): void => {
  into.inputTokens += g.inputTokens
  into.cacheWriteTokens += g.cacheWriteTokens
  into.cacheReadTokens += g.cacheReadTokens
  into.outputTokens += g.outputTokens
}

/** 把 (tool, model, project) 分组行汇总成「项目 → 模型明细」的成本树 */
export function rollupCosts(groups: TokenGroupRow[]): CostRollup {
  const projects = new Map<
    string,
    { costUsd: number; tokens: TokenTotals; models: Map<string, ModelCost> }
  >()

  for (const g of groups) {
    const cost = eventCostUsd(g)
    const proj =
      projects.get(g.project) ??
      (() => {
        const p = { costUsd: 0, tokens: zeroTokens(), models: new Map<string, ModelCost>() }
        projects.set(g.project, p)
        return p
      })()
    proj.costUsd += cost
    addTokens(proj.tokens, g)

    const modelKey = `${g.tool}:${g.model}`
    const model =
      proj.models.get(modelKey) ??
      (() => {
        const m: ModelCost = {
          model: g.model,
          tool: g.tool,
          costUsd: 0,
          estimated: rateForModel(g.model).estimated ?? false,
          tokens: zeroTokens(),
        }
        proj.models.set(modelKey, m)
        return m
      })()
    model.costUsd += cost
    addTokens(model.tokens, g)
  }

  const projectList: ProjectCost[] = Array.from(projects.entries())
    .map(([project, p]) => ({
      project,
      costUsd: p.costUsd,
      tokens: p.tokens,
      models: Array.from(p.models.values()).sort((a, b) => b.costUsd - a.costUsd),
    }))
    .sort((a, b) => b.costUsd - a.costUsd)

  return {
    totalUsd: projectList.reduce((sum, p) => sum + p.costUsd, 0),
    projects: projectList,
  }
}
