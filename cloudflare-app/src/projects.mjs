import {requireValue,text} from './money.mjs'
export const projectIcons=['shopping','train','medical','card','fitness','sofa','droplet','phone','home','plane','music','users','income','circle']
const presets=[
  [/买菜|外食|日用品|理发/,'shopping'],
  [/交通/,'train'],[/医疗/,'medical'],[/自由/,'card'],
  [/订阅|健身/,'fitness'],[/家具|家电|收纳|装饰/,'sofa'],
  [/水电|燃气/,'droplet'],[/通信/,'phone'],[/租房|房租/,'home'],
  [/旅行|回国/,'plane'],[/音乐|演唱|电影/,'music'],[/社交|桌游/,'users'],
]
const activeProjectIdsSql=`SELECT COALESCE(group_concat(id,','),'') FROM (
    SELECT c.id
    FROM categories c
    LEFT JOIN categories p ON p.id=c.parent
    JOIN actions a ON a.id=COALESCE(c.action_id,p.action_id)
    WHERE c.disabled=0 AND c.archived=0 AND c.analysis_disabled=0
      AND COALESCE(p.disabled,0)=0 AND COALESCE(p.archived,0)=0 AND COALESCE(p.analysis_disabled,0)=0
      AND a.disabled=0 AND a.handle=? AND a.exempt=0
      AND NOT EXISTS(SELECT 1 FROM categories d WHERE d.parent=c.id AND d.disabled=0)
    ORDER BY c.id
  )`

const categoryRowSql=`SELECT c.id,c.name,c.parent,c.archived,c.disabled,c.analysis_disabled,
    COALESCE(c.action_id,p.action_id) AS action_id,a.handle,a.exempt,
    COALESCE(f.icon,NULL) AS icon,f.position,COALESCE(f.revision,0) AS revision
  FROM categories c
  LEFT JOIN categories p ON p.id=c.parent
  LEFT JOIN actions a ON a.id=COALESCE(c.action_id,p.action_id)
  LEFT JOIN category_preferences f ON f.category_id=c.id
  WHERE c.id=?`

const projectHandle=direction=>direction==='income'?0:1
const directionValue=direction=>{
  requireValue(['expense','income'].includes(direction),'请选择收入或支出')
  return projectHandle(direction)
}
const requestIdValue=requestId=>{
  requireValue(typeof requestId==='string'&&/^[A-Za-z0-9_-]{12,100}$/.test(requestId),'缺少稳定的分类请求编号')
  return requestId
}
const categoryBody=body=>{
  requireValue(body&&typeof body==='object'&&!Array.isArray(body),'分类内容无效')
  const name=text(body.name,50)
  requireValue(name,'分类名称必填')
  requireValue(projectIcons.includes(body.icon),'请选择可用图标')
  return {name,icon:body.icon}
}

export async function getProjectChoices(db,handle=1,{includeArchived=false}={}){
  requireValue([0,1].includes(handle),'收支方向无效')
  const archivedWhere=includeArchived?'':' AND c.archived=0 AND COALESCE(p.archived,0)=0'
  const {results}=await db.prepare(`SELECT c.id,c.name,c.archived,COALESCE(p.archived,0) AS parent_archived,COALESCE(c.action_id,p.action_id) AS action_id,f.icon,f.position,f.revision,COALESCE(policy.period,'month') AS budget_period,COALESCE(policy.enabled,1) AS budget_enabled,COALESCE(policy.revision,0) AS budget_revision,family.key AS family_key
    FROM categories c LEFT JOIN categories p ON p.id=c.parent JOIN actions a ON a.id=COALESCE(c.action_id,p.action_id)
    LEFT JOIN category_preferences f ON f.category_id=c.id
    LEFT JOIN category_budget_policies policy ON policy.category_id=c.id
    LEFT JOIN family_categories family ON family.category_id=c.id
    WHERE c.disabled=0 AND c.analysis_disabled=0 AND COALESCE(p.disabled,0)=0 AND COALESCE(p.analysis_disabled,0)=0${archivedWhere}
      AND a.disabled=0 AND a.handle=? AND a.exempt=0
      AND NOT EXISTS(SELECT 1 FROM categories d WHERE d.parent=c.id AND d.disabled=0)`).bind(handle).all()
  return results.map(row=>{
    const index=handle===1?presets.findIndex(([pattern])=>pattern.test(row.name)):-1,match=presets[index]
    return {id:row.id,name:row.name,label:row.name,subtitle:'',
      icon:row.icon||match?.[1]||(handle===0?'income':'circle'),revision:row.revision||0,position:row.position??(index<0?1000+row.id:index),actionId:row.action_id,archived:!!row.archived||!!row.parent_archived,budgetPeriod:row.budget_period,familyKey:row.family_key??null,budgetEnabled:row.budget_enabled!==0,budgetRevision:row.budget_revision}
  }).sort((a,b)=>a.position-b.position||a.id-b.id)
}
export const getProjects=(db,options)=>getProjectChoices(db,1,options)

async function normalAction(db,handle){
  return db.prepare('SELECT id FROM actions WHERE handle=? AND exempt=0 AND disabled=0 ORDER BY id LIMIT 1').bind(handle).first()
}

async function projectById(db,id,includeArchived=true){
  const [expense,income]=await Promise.all([
    getProjectChoices(db,1,{includeArchived}),
    getProjectChoices(db,0,{includeArchived}),
  ])
  return [...expense,...income].find(project=>project.id===id)
}

async function categoryNameConflict(db,handle,name){
  return db.prepare(`SELECT c.id
    FROM categories c
    LEFT JOIN categories p ON p.id=c.parent
    JOIN actions a ON a.id=COALESCE(c.action_id,p.action_id)
    WHERE c.disabled=0 AND c.archived=0 AND c.analysis_disabled=0
      AND COALESCE(p.disabled,0)=0 AND COALESCE(p.archived,0)=0 AND COALESCE(p.analysis_disabled,0)=0
      AND a.disabled=0 AND a.handle=? AND a.exempt=0 AND lower(trim(c.name))=lower(?)
    LIMIT 1`).bind(handle,name).first()
}

async function categoryFromRequest(db,requestId,body){
  const row=await db.prepare('SELECT * FROM category_creation_requests WHERE request_id=?').bind(requestId).first()
  if(!row)return null
  requireValue(row.direction===body.direction&&row.name===body.name&&row.icon===body.icon,'该请求已保存其他内容',409)
  requireValue(Number.isSafeInteger(row.category_id)&&row.category_id>0,'分类创建请求状态无效',409)
  return projectById(db,row.category_id,true)
}

export async function createProjectCategory(db,body){
  requireValue(body&&typeof body==='object'&&!Array.isArray(body),'分类内容无效')
  const handle=directionValue(body.direction),requestId=requestIdValue(body.requestId),{name,icon}=categoryBody(body)
  const old=await categoryFromRequest(db,requestId,{direction:body.direction,name,icon})
  if(old)return old
  const action=await normalAction(db,handle)
  requireValue(action,'账本尚无可用的普通收支类型',409)
  if(await categoryNameConflict(db,handle,name)){
    // Another request with this key can commit between the first idempotency
    // read and the duplicate-name read. Resolve the committed request first.
    const raced=await categoryFromRequest(db,requestId,{direction:body.direction,name,icon})
    if(raced)return raced
    requireValue(false,'同方向已存在同名分类',409)
  }
  const projects=await getProjectChoices(db,handle)
  const position=projects.reduce((max,project)=>Math.max(max,project.position),-1)+1
  const batch=[
    db.prepare(`INSERT OR IGNORE INTO category_creation_requests(request_id,direction,name,icon,category_id)
      VALUES(?,?,?,?,NULL)`).bind(requestId,body.direction,name,icon),
    db.prepare(`INSERT INTO categories(name,action_id,parent,archived,disabled,analysis_disabled)
      SELECT ?,?,-1,0,0,0
      WHERE EXISTS(SELECT 1 FROM category_creation_requests WHERE request_id=? AND category_id IS NULL AND direction=? AND name=? AND icon=?)
        AND EXISTS(SELECT 1 FROM actions WHERE id=? AND handle=? AND disabled=0 AND exempt=0)
        AND NOT EXISTS(SELECT 1 FROM categories c LEFT JOIN categories p ON p.id=c.parent
          JOIN actions a ON a.id=COALESCE(c.action_id,p.action_id)
          WHERE c.disabled=0 AND c.archived=0 AND c.analysis_disabled=0
            AND COALESCE(p.disabled,0)=0 AND COALESCE(p.archived,0)=0 AND COALESCE(p.analysis_disabled,0)=0
            AND a.disabled=0 AND a.handle=? AND a.exempt=0 AND lower(trim(c.name))=lower(?))`)
      .bind(name,action.id,requestId,body.direction,name,icon,action.id,handle,handle,name),
    db.prepare(`UPDATE category_creation_requests SET category_id=last_insert_rowid()
      WHERE request_id=? AND category_id IS NULL AND changes()=1`).bind(requestId),
    db.prepare(`INSERT OR REPLACE INTO category_order_guards(id,expected_count,changed_count,expected_ids,actual_ids)
      VALUES(1,1,changes(),'create','create')`),
    db.prepare(`INSERT OR IGNORE INTO category_preferences(category_id,name,icon,position,revision)
      SELECT c.id,c.name,?,?,1 FROM categories c
      JOIN category_creation_requests r ON r.category_id=c.id
      WHERE r.request_id=?`).bind(icon,position,requestId),
  ]
  try{await db.batch(batch)}catch(error){
    const raced=await categoryFromRequest(db,requestId,{direction:body.direction,name,icon})
    if(raced)return raced
    throw Object.assign(new Error('分类创建请求已修改，请刷新后重试'),{status:409,cause:error})
  }
  const created=await categoryFromRequest(db,requestId,{direction:body.direction,name,icon})
  requireValue(created,'分类创建未完成，请刷新后重试',409)
  return created
}

export async function archiveProjectCategory(db,id,body){
  requireValue(body&&typeof body==='object'&&!Array.isArray(body),'分类删除内容无效')
  requireValue(Number.isSafeInteger(body.revision)&&body.revision>=0,'分类版本无效',409)
  const project=await projectById(db,id,true)
  requireValue(project,'分类不存在或不可归档',404)
  requireValue(!project.archived,'分类已归档',409)
  requireValue(project.revision===body.revision,'分类已修改，请刷新后重试',409)
  const raw=await db.prepare(categoryRowSql).bind(id).first()
  requireValue(raw&&raw.handle!==2&&!raw.exempt&&raw.disabled===0&&raw.analysis_disabled===0,'仅支持普通收入或支出叶子分类')
  const children=await db.prepare('SELECT 1 FROM categories WHERE parent=? AND disabled=0 LIMIT 1').bind(id).first()
  requireValue(!children,'分组不能作为分类归档')
  const seed=db.prepare(`INSERT OR IGNORE INTO category_preferences(category_id,name,icon,position,revision)
    VALUES(?,?,?,?,0)`).bind(id,raw.name,project.icon,project.position)
  const archive=db.prepare(`UPDATE categories SET archived=1 WHERE id=? AND archived=0 AND disabled=0 AND analysis_disabled=0
    AND NOT EXISTS(SELECT 1 FROM categories d WHERE d.parent=categories.id AND d.disabled=0)
    AND EXISTS(SELECT 1 FROM actions a WHERE a.id=COALESCE(categories.action_id,(SELECT parent.action_id FROM categories parent WHERE parent.id=categories.parent)) AND a.disabled=0 AND a.handle IN(0,1) AND a.exempt=0)
    AND COALESCE((SELECT revision FROM category_preferences WHERE category_id=?),0)=?`).bind(id,id,body.revision)
  const archiveGuard=db.prepare(`INSERT OR REPLACE INTO category_order_guards(id,expected_count,changed_count,expected_ids,actual_ids)
    VALUES(1,1,changes(),'archive','archive')`)
  const bump=db.prepare('UPDATE category_preferences SET revision=revision+1 WHERE category_id=? AND revision=?').bind(id,body.revision)
  const bumpGuard=db.prepare(`INSERT OR REPLACE INTO category_order_guards(id,expected_count,changed_count,expected_ids,actual_ids)
    VALUES(1,1,changes(),'archive','archive')`)
  try{await db.batch([seed,archive,archiveGuard,bump,bumpGuard])}catch(error){
    throw Object.assign(new Error('分类已修改，请刷新后重试'),{status:409,cause:error})
  }
  return true
}

function orderUpdateSql(){
  return `WITH requested(id,position,revision) AS (
      SELECT CAST(json_extract(value,'$.id') AS INTEGER),CAST(json_extract(value,'$.position') AS INTEGER),
        CAST(json_extract(value,'$.revision') AS INTEGER) FROM json_each(?)
    )
    UPDATE category_preferences SET
      position=(SELECT position FROM requested WHERE requested.id=category_preferences.category_id),
      revision=revision+1
      WHERE category_id IN (SELECT id FROM requested)
      AND revision=(SELECT revision FROM requested WHERE requested.id=category_preferences.category_id)
      AND EXISTS(SELECT 1 FROM categories c LEFT JOIN categories p ON p.id=c.parent
        JOIN actions a ON a.id=COALESCE(c.action_id,p.action_id)
        WHERE c.id=category_preferences.category_id AND c.disabled=0 AND c.archived=0 AND c.analysis_disabled=0
          AND COALESCE(p.disabled,0)=0 AND COALESCE(p.archived,0)=0 AND COALESCE(p.analysis_disabled,0)=0
          AND a.disabled=0 AND a.handle=? AND a.exempt=0
          AND NOT EXISTS(SELECT 1 FROM categories d WHERE d.parent=c.id AND d.disabled=0))`
}

export async function reorderProjectCategories(db,body){
  requireValue(body&&typeof body==='object'&&!Array.isArray(body),'分类排序内容无效')
  const handle=directionValue(body.direction)
  requireValue(Array.isArray(body.items),'分类排序内容无效')
  const current=await getProjectChoices(db,handle),currentIds=current.map(project=>project.id),seen=new Set(),items=body.items.map(item=>{
    requireValue(item&&typeof item==='object'&&!Array.isArray(item),'分类排序内容无效')
    requireValue(Number.isSafeInteger(item.id)&&item.id>0&&Number.isSafeInteger(item.revision)&&item.revision>=0,'分类排序内容无效')
    requireValue(!seen.has(item.id),'分类排序内容无效',409);seen.add(item.id)
    return {id:item.id,revision:item.revision}
  })
  requireValue(items.length===currentIds.length&&items.every(item=>seen.has(item.id))&&currentIds.every(id=>seen.has(id)),'分类列表已修改，请刷新后重试',409)
  const currentMap=new Map(current.map(project=>[project.id,project]))
  requireValue(items.every(item=>currentMap.get(item.id)?.revision===item.revision),'分类列表已修改，请刷新后重试',409)
  const expectedIds=[...currentIds].sort((a,b)=>a-b).join(','),statements=[]
  // Seed missing metadata in one statement; use current DB names so ordering
  // cannot overwrite a native category rename that occurred after the read.
  statements.push(db.prepare(`INSERT OR IGNORE INTO category_preferences(category_id,name,icon,position,revision)
    SELECT c.id,c.name,json_extract(item.value,'$.icon'),json_extract(item.value,'$.position'),0
    FROM json_each(?) item JOIN categories c ON c.id=json_extract(item.value,'$.id')
    WHERE c.disabled=0 AND c.archived=0`).bind(JSON.stringify(current.map(({id,icon,position})=>({id,icon,position})))))
  const requested=JSON.stringify(items.map((item,index)=>({id:item.id,revision:item.revision,position:index})))
  statements.push(db.prepare(orderUpdateSql()).bind(requested,handle))
  statements.push(db.prepare(`INSERT OR REPLACE INTO category_order_guards(id,expected_count,changed_count,expected_ids,actual_ids)
    VALUES(1,?,changes(),?,(${activeProjectIdsSql}))`).bind(items.length,expectedIds,handle))
  try{await db.batch(statements)}catch(error){
    throw Object.assign(new Error('分类列表已修改，请刷新后重试'),{status:409,cause:error})
  }
  return getProjectChoices(db,handle)
}
export async function saveProjectCategory(db,id,body){
  requireValue(body&&typeof body==='object'&&!Array.isArray(body),'分类编辑内容无效')
  const [expenses,incomes]=await Promise.all([getProjectChoices(db,1),getProjectChoices(db,0)])
  const choices=[...expenses,...incomes]
  const project=choices.find(row=>row.id===id)
  requireValue(project,'分类不存在或不可编辑',404)
  const name=text(body.name,50)
  requireValue(name,'分类名称必填')
  requireValue(projectIcons.includes(body.icon),'请选择可用图标')
  requireValue(Number.isSafeInteger(body.revision)&&body.revision===project.revision,'分类已修改，请刷新后重试',409)
  const result=await db.prepare(`INSERT INTO category_preferences(category_id,name,icon,position,revision)
    SELECT ?,?,?,?,1 WHERE EXISTS(SELECT 1 FROM categories WHERE id=? AND disabled=0 AND archived=0 AND analysis_disabled=0)
    ON CONFLICT(category_id) DO UPDATE SET name=excluded.name,icon=excluded.icon,revision=category_preferences.revision+1
      WHERE category_preferences.revision=? AND EXISTS(SELECT 1 FROM categories WHERE id=excluded.category_id AND disabled=0 AND archived=0 AND analysis_disabled=0)`)
    .bind(id,name,body.icon,project.position,id,body.revision).run()
  requireValue(result.meta.changes>0,'分类已修改，请刷新后重试',409)
  return (await getProjectChoices(db,incomes.some(row=>row.id===id)?0:1)).find(row=>row.id===id)
}
