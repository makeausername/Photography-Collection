export const SUBJECT_CATEGORIES = Object.freeze(['山川湖海', '星空银河', '朝霞晚霞', '云海雾景', '人像写真']);

// Existing categories remain accessible until the photographer reclassifies those works.
export function orderedCategories(works = []) {
  return [...new Set([...SUBJECT_CATEGORIES, ...works.map(work => work.category).filter(Boolean)])];
}

export const expandedCategories = [...SUBJECT_CATEGORIES,'城市建筑','江南园林','人文古迹'];
const names = value => [...new Set((value || '').split(/[,，、\n]/).map(v=>v.trim()).filter(Boolean))];
export function categoryOptions(works,settings={},visibleOnly=false){
  const present=new Set(works.map(w=>w.category).filter(Boolean));
  const hidden=new Set(names(settings.hiddenCategories));
  const ordered=new Set([...names(settings.categoryOrder),...expandedCategories,...present]);
  return [...ordered].filter(name=>!visibleOnly || (present.has(name)&&!hidden.has(name)));
}
export function categoryFields(input,previous){
  const fields={};
  for(const key of ['categoryOrder','hiddenCategories']){
    const value=input[key]??previous[key]??'';
    if(typeof value!=='string'||value.length>600||names(value).some(name=>name.length>40))throw Error('题材名称不能超过 40 个字符，列表最多 600 个字符');
    fields[key]=names(value).join('、');
  }
  return fields;
}
