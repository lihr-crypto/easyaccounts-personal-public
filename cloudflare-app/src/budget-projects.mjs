import {getProjectChoices} from './projects.mjs'
import {hiddenRental} from './budget-policy.mjs'
import {requireValue} from './money.mjs'

export async function budgetProjectChoices(db){
  return (await getProjectChoices(db,1)).filter(project=>!hiddenRental(project))
}

export async function saveBudgetProject(db,id,body){
  requireValue(body&&typeof body==='object'&&!Array.isArray(body)&&Object.keys(body).every(k=>['revision','enabled','period'].includes(k)),'预算项目内容无效')
  requireValue(typeof body.enabled==='boolean'&&Number.isSafeInteger(body.revision)&&body.revision>=0,'预算项目内容无效')
  const project=(await getProjectChoices(db,1,{includeArchived:true})).find(p=>p.id===id)
  requireValue(project&&!hiddenRental(project),'预算项目不存在',404)
  requireValue(!project.archived||!body.enabled,'已归档分类不能添加到预算',409)
  const period=body.period??project.budgetPeriod
  requireValue(['month','year'].includes(period),'预算周期无效')
  // The household template retains its fixed/variable semantics. Newly
  // created custom projects can choose their own tracking period.
  requireValue(!project.familyKey||period===project.budgetPeriod,'家庭项目预算周期不能更改')
  requireValue(project.budgetRevision===body.revision,'预算项目已修改，请刷新后重试',409)
  const result=await db.prepare(`INSERT INTO category_budget_policies(category_id,period,enabled,revision)
    SELECT ?,?,?,1 WHERE (?=0 OR EXISTS(SELECT 1 FROM category_budget_policies WHERE category_id=? AND revision=?)) AND EXISTS(SELECT 1 FROM categories WHERE id=? AND archived=? AND disabled=0 AND analysis_disabled=0)
    ON CONFLICT(category_id) DO UPDATE SET period=excluded.period,enabled=excluded.enabled,revision=category_budget_policies.revision+1
      WHERE category_budget_policies.revision=? AND EXISTS(SELECT 1 FROM categories WHERE id=? AND archived=? AND disabled=0 AND analysis_disabled=0)`)
    .bind(id,period,body.enabled?1:0,body.revision,id,body.revision,id,project.archived?1:0,body.revision,id,project.archived?1:0).run()
  requireValue(result.meta.changes===1,'预算项目已修改，请刷新后重试',409)
  return (await getProjectChoices(db,1,{includeArchived:true})).find(p=>p.id===id)
}
