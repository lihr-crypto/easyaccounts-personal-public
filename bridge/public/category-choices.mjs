export function categoryChoices(select,items,chosen='',placeholder='请选择分类') {
  select.replaceChildren(new Option(placeholder,''))
  const groups=new Map()
  for(const item of items) {
    let target=select
    if(item.group) {
      if(!groups.has(item.group)) {
        const group=document.createElement('optgroup');group.label=item.group;select.append(group);groups.set(item.group,group)
      }
      target=groups.get(item.group)
    }
    target.append(new Option(item.shortName||item.name,item.id))
  }
  select.value=String(chosen||'')
}
