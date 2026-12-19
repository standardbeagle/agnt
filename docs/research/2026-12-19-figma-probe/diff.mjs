import { readFileSync } from 'node:fs'

const [plan,result,baseline,current]=process.argv.slice(2).map(file=>JSON.parse(readFileSync(file)))
const map=result.map||result
const index=rows=>new Map((rows.rows||rows).map(r=>[r.id,r]))
const before=index(baseline), after=index(current), nodes=new Map()
function visit(p){
  if(map[p.id])nodes.set(map[p.id],p)
  p.children?.forEach(visit)
}
visit(plan.root)
const direct=[],derived=[],renamed=[],added=[],removed=[]
const names=new Map(plan.vars.map(v=>[result.vars?.[v.declId],v.declId.split(':').at(-1)]).filter(([k])=>k))
const decls=new Map(Object.entries(result.vars||{}).map(([decl,id])=>[id,decl]))
function equal(a,b,k){
  if(a===b)return true
  if(typeof a==='number'&&typeof b==='number'){
    const tol=/opacity|^op$|^position$|^r$|^g$|^b$|^a$/.test(k)?1/255:/rot|Count|Span|Index|^start$|^end$/.test(k)?0:.5
    return Math.abs(a-b)<=tol+1e-9
  }
  if([a,b].every(v=>typeof v==='string'&&/^#[\da-f]{6}$/i.test(v))&&/color|hex|VariableID|VariableMode/i.test(k))
    return [1,3,5].every(i=>Math.abs(parseInt(a.slice(i,i+2),16)-parseInt(b.slice(i,i+2),16))<=1)
  if(!a||!b||typeof a!=='object'||typeof b!=='object')return false
  return keys(a,b).every(f=>equal(a[f]??(f==='opacity'?1:undefined),b[f]??(f==='opacity'?1:undefined),f))
}
const keys=(a,b)=>[...new Set([...Object.keys(a),...Object.keys(b)])]
const defaults={rot:0,op:1,v:true,clip:false,blend:'PASS_THROUGH',pos:'AUTO',ch:[],fills:[],strokes:[],effects:[],radii:[0,0,0,0]}
const layoutDefaults={mode:'NONE',itemSpacing:0,paddingTop:0,paddingRight:0,paddingBottom:0,paddingLeft:0,
  primaryAxisAlignItems:'MIN',counterAxisAlignItems:'MIN',layoutWrap:'NO_WRAP',strokesIncludedInLayout:false,itemReverseZIndex:false}
function textSource(p,a,b){
  let start=0,end=a.length,tail=b.length
  while(start<end&&a[start]===b[start])start++
  while(end>start&&tail>start&&a[end-1]===b[tail-1]){end--;tail--}
  const ids=new Set(p.snapshotNodes.filter(({range:r})=>r&&
    (start===end?r[0]<=start&&r[1]>=end:r[0]<end&&r[1]>start)).map(r=>r.id))
  return {css:p.inv.chars.css,declId:p.inv.chars.declId,snapshotNodes:[...ids],
    ...(ids.size===1?{exact:true}:{ambiguous:true})}
}
function bindingId(v){
  if(Array.isArray(v))return v.length===1?bindingId(v[0]):undefined
  return v?.id||v?.boundVariables?.color?.id
}
function literal(v){
  const name=names.get(bindingId(v))
  if(name)return 'var('+name+')'
  if(v?.length===1&&v[0]?.type==='SOLID'&&v[0].opacity==null)return v[0].color
  return v
}
const oldVars=baselineVars(before),newVars=baselineVars(after)
function baselineVars(rows){
  return [...rows.values()].find(r=>r.vars)?.vars||{}
}
const tokenEdits=new Set(keys(oldVars,newVars).filter(id=>!equal(oldVars[id]?.values,newVars[id]?.values,id)))
function uses(vid){
  function bound(v){
    return v&&typeof v==='object'&&(v.id===vid||Object.values(v).some(bound))
  }
  return [...after.values()].filter(r=>bound([r.bv,r.fills,r.strokes,r.text?.segs])).length
}
for(const [id,b] of after)if(!before.has(id))added.push(b)
for(const [id,old] of before){
  if(!after.has(id)){removed.push({id,n:old.n});continue}
  const a={...defaults,...old}, b={...defaults,...after.get(id)}, p=nodes.get(id)
  if(a.n!==b.n)renamed.push({id,old:a.n,new:b.n})
  const changedMode=!equal(a.sz,b.sz)||!equal(a.constraints,b.constraints)||a.pos!==b.pos||a.p!==b.p
  const auto=after.get(b.p)?.lay?.mode
  function change(field,x,y,key=field,inv=p?.inv?.[key]){
    if(equal(x,y,key))return
    const row={id,planId:p?.id,field,old:x??null,new:y??null}
    const token=bindingId(b.bv?.[key])||bindingId(y)
    if(tokenEdits.has(token)&&token===(bindingId(a.bv?.[key])||bindingId(x))){
      derived.push({...row,variable:token})
      return
    }
    const size=field==='w'||field==='h'
    const position=field==='x'||field==='y'
    // same binding, new resolved value: the variable (or its alias target) changed, and that is reported once
    if(bindingId(x)&&bindingId(x)===bindingId(y)){ derived.push({...row,variable:bindingId(x)});return }
    if(field==='bv.fills'||field==='bv.strokes')return // the paint itself already reports a rebinding
    if(!changedMode&&((position&&auto&&auto!=='NONE'&&b.pos!=='ABSOLUTE')||
      (size&&['HUG','FILL'].includes(b.sz?.[field==='w'?0:1])))){
      derived.push(row)
      return
    }
    if(field==='chars'&&p?.inv.chars)inv=textSource(p,x,y)
    if(bindingId(y)&&!names.has(bindingId(y)))inv=null
    const translation={css:inv?.css??null,declId:inv?.declId??null,old:literal(x)??null,new:literal(y)??null}
    if(field.startsWith('bv.')&&y==null)translation.new=b.lay?.[key]??b.grid?.[key]??literal(b[key])??layoutDefaults[key]??null
    direct.push({...row,...inv,...translation,...(!inv?{none:true}:{}),...(size&&!changedMode?{unresolved:true}:{})})
  }
  change('moved',a.p,b.p)
  const stable=k=>before.get(k)?.p===id&&after.get(k)?.p===id
  change('order',a.ch.filter(stable),b.ch.filter(stable))
  for(const k of keys(a,b)){
    if(['id','n','p','ch','pd'].includes(k))continue
    if(k==='vars'){
      const left=a.vars||{},right=b.vars||{}
      for(const vid of keys(left,right)){
        if(equal(left[vid],right[vid],vid))continue
        const inv=names.has(vid)?{css:names.get(vid),declId:decls.get(vid),exact:true,uses:uses(vid)}:null
        const path='variable.'+vid
        change(path+'.name',left[vid]?.name,right[vid]?.name,'name',null)
        const x=left[vid]?.values||{},y=right[vid]?.values||{}
        for(const mode of keys(x,y))change(path+'.'+mode,x[mode],y[mode],'color',inv)
      }
    }else if(['lay','grid','bv','text','stroke'].includes(k)){
      const base=k==='lay'?layoutDefaults:{}
      const left={...base,...a[k]},right={...base,...b[k]}
      for(const f of keys(left,right)){
        if(f==='segs'){
          const strip=(list,row)=>list?.map(({start,end,fills,...s})=>({
            ...s,...(left.chars===right.chars?{start,end}:{}),...(row.fills==='mixed'?{fills}:{})}))
          const x=strip(left[f],a),y=strip(right[f],b)
          if(x?.length===y?.length&&x){
            x.forEach((seg,i)=>{
              const range=p?.text?.ranges.find(r=>r.range[0]===left[f][i].start&&r.range[1]===left[f][i].end)
              for(const prop of keys(seg,y[i])){
                const inv=range?(prop==='fills'?range.inv:null):p?.inv[prop]
                change('segs.'+i+'.'+prop,seg[prop],y[i][prop],prop,inv)
              }
            })
          }else change(f,x,y)
        }else change(k==='bv'?'bv.'+f:f,left[f],right[f],f)
      }
    }else if(k==='fills'&&Array.isArray(a.fills)&&Array.isArray(b.fills)&&a.fills.length===b.fills.length&&a.fills.length>1){
      a.fills.forEach((v,i)=>change('fills.'+i,[v],[b.fills[i]],p?.inv['fills.'+i]?'fills.'+i:'fills'))
    }else change(k,a[k],b[k],({w:'width',h:'height'})[k]||k)
  }
}
console.log(JSON.stringify({direct,derived,renamed,added,removed}))
