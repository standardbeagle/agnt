import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

const hash = data => createHash('sha256').update(data).digest('hex')
const raw = readFileSync(process.argv[2])
const snap = JSON.parse(raw)
const limits=[], vars=[], images={}
const stats={nodes:0,wrappers:0,frozenParents:0,autoLayout:0,grid:0,text:0,images:0}
const sides=['top','right','bottom','left']
const cap=s=>s[0].toUpperCase()+s.slice(1)
const px=v=>parseFloat(v)||0
const edge=(n,k)=>sides.map(s=>px(n.css[k+'-'+s]))
const border=n=>sides.map(s=>px(n.css['border-'+s+'-width']))
const authored=(n,k)=>n.declared?.[k]?.value
const onlyVar=/^var\(\s*(--[\w-]+)\s*\)$/
function limit(n,property,did,why,css=authored(n,property)??n.css[property],tier='approximates'){
  limits.push({node:n.id,property,css:css??null,tier,did,why})
}
function rgba(s='transparent'){
  const named={transparent:'#00000000',black:'#000000',white:'#ffffff'}
  s=named[s]||s
  if(s.startsWith('#')){
    const hex=s.length<=5?[...s.slice(1)].map(x=>x+x).join(''):s.slice(1)
    const [r,g,b,a=1]=hex.match(/../g).map(x=>parseInt(x,16)/255)
    return {r,g,b,a}
  }
  if(!/^rgba?\(/.test(s)) throw Error('Unsupported color '+s)
  const [r,g,b,a=1]=s.match(/[\d.]+%?/g).map((v,i)=>px(v)/(v.endsWith('%')?100:i===3?1:255))
  return {r,g,b,a}
}
const tokens=snap.customProps||[]
for(const t of tokens){
  const type={px:'FLOAT',color:'COLOR'}[t.kind]
  if(!type || /\b(calc|clamp|min|max|color-mix)\(/.test(t.value)){
    limit(snap.root,t.name,'left unbound','unsupported variable expression',t.value,'does not map')
    continue
  }
  const path=t.name.slice(2).replaceAll('-','/')
  let name=path.includes('/')?path:(type==='COLOR'?'color/':'space/')+path
  if(t.selector!==':root' && tokens.some(o=>o!==t&&o.name===t.name)) name+=' · '+t.selector.replace(/[.{}]/g,'_') // Figma rejects these in variable names
  vars.push({declId:t.declId,name,type,value:type==='COLOR'?rgba(t.resolved):px(t.resolved),
    aliasOf:onlyVar.test(t.value)?t.aliasOf:undefined})
}
const types=new Map(vars.map(t=>[t.declId,t.type]))
function binding(n,k,type){
  const d=n.declared?.[k]
  if(d && onlyVar.test(d.value) && types.get(d.varDecl)===type) return d.varDecl
}
function inverse(n,css,ambiguous=false){
  const d=n.declared?.[css], v=binding(n,css,/color/.test(css)?'COLOR':'FLOAT')
  const exact=!!d&&!ambiguous&&(!!v||(!/var\(|%|em|vw|vh|calc\(|auto|content|inherit/.test(d.value)))
  return {css,declId:d?.declId??null,...(exact?{exact:true}:{ambiguous:true}),var:v}
}
function node(n,type,role,name,b=n.box){
  return {id:'s'+(++stats.nodes),type,role,name,snapshotNodes:[n.id],w:b.w,h:b.h,
    sizingH:'FIXED',sizingV:'FIXED',inv:{}}
}
function label(n){
  const a=n.attrs||{}
  const cls=(n.classes||[]).filter(s=>/^[a-z][\w-]*$/i.test(s)&&
    !/^(?:[mp][trblxy]?|w|h|bg|text|flex|grid|gap|items|justify|rounded|border|shadow)(?:-|$)|[a-f0-9]{7,}/i.test(s))
  return n.generated||a['data-component']||a['data-testid']||n.idAttr||cls.sort((a,b)=>b.length-a.length)[0]||n.tag
}
function split(s,sep=','){
  let depth=0, start=0
  const list=[]
  for(let i=0;i<s.length;i++){
    if(s[i]==='(') depth++
    if(s[i]===')') depth--
    if(!depth&&s[i]===sep){ list.push(s.slice(start,i).trim()); start=i+1 }
  }
  return list.concat(s.slice(start).trim()).filter(Boolean)
}
function gradient(n,s){
  const args=split(s.slice(s.indexOf('(')+1,-1)), {w,h}=n.box
  const angular=s.includes('conic-gradient'),radial=s.includes('radial-gradient')
  const type=angular?'GRADIENT_ANGULAR':radial?'GRADIENT_RADIAL':'GRADIENT_LINEAR'
  if((angular||radial)&&!/^(rgb|#|transparent|white|black)/.test(args[0]))args.shift()
  if(angular||radial||s.startsWith('repeating-'))
    limit(n,'background-image','one '+type+' fill','center, extent, phase and repetitions approximated',s)
  let dx=0,dy=1
  if(args[0].startsWith('to ')){
    const side=args.shift()
    dx=+side.includes('right')-side.includes('left')
    dy=+side.includes('bottom')-side.includes('top')
    if(dx&&dy){dx*=h;dy*=w}
    const norm=Math.hypot(dx,dy)
    dx/=norm;dy/=norm
  }else if(/(deg|turn|rad)$/.test(args[0])){
    const a=args.shift(), rad=px(a)*(a.endsWith('turn')?2*Math.PI:a.endsWith('rad')?1:Math.PI/180)
    dx=Math.sin(rad);dy=-Math.cos(rad)
  }
  // Project normalized box coordinates onto the CSS gradient line.
  const length=(radial?Math.hypot(w,h)/2:Math.abs(w*dx)+Math.abs(h*dy))||1
  const row=(x,y)=>[x,y,(1-x-y)/2]
  const gradientTransform=angular||radial?[[1,0,0],[0,1,0]]:[row(w*dx/length,h*dy/length),row(-w*dy/length,h*dx/length)]
  const stops=args.flatMap(arg=>{
    const [c,...at]=split(arg,' ')
    return (at.length?at:[null]).map(v=>({color:rgba(c),position:v==null?null:px(v)/(v.endsWith('%')?100:v.endsWith('deg')?360:v.endsWith('turn')?1:length)}))
  })
  stops[0].position??=0
  stops.at(-1).position??=1
  let last=0
  for(let i=1;i<stops.length;i++) if(stops[i].position!=null){
    const lo=stops[last].position, hi=Math.min(1,Math.max(lo,stops[i].position))
    for(let j=last+1;j<=i;j++) stops[j].position=lo+(hi-lo)*(j-last)/(i-last)
    last=i
  }
  if(stops.some((s,i)=>i&&s.position===stops[i-1].position))limit(n,'background-image','coincident stops','hard stop approximation',s)
  return {type,gradientTransform,gradientStops:stops}
}
function image(n,uri,size){
  if(!uri?.startsWith('data:')){
    limit(n,'src','omitted image','expected embedded asset',uri,'does not map')
    return
  }
  const img=hash(uri).slice(0,12)
  images[img]=uri
  stats.images++
  return {type:'IMAGE',img,scaleMode:size==='contain'?'FIT':'FILL'}
}
function solid(n,k){
  const {a,...color}=rgba(n.css[k]??(k==='color'?'black':'transparent'))
  return {type:'SOLID',color,opacity:a,var:binding(n,k,'COLOR')}
}
function shadows(n,key){
  const s=n.css[key]
  if(!s||s==='none')return []
  if(key==='text-shadow')limit(n,key,'DROP_SHADOW','effect applies to the entire text layer')
  return split(s).map(layer=>{
    const parts=split(layer,' '), [x,y,radius=0,spread=0]=parts.filter(v=>/^-?[\d.]/.test(v)).map(px)
    return {type:parts.includes('inset')?'INNER_SHADOW':'DROP_SHADOW',color:rgba(parts.find(v=>/^rgba?\(|^#/.test(v))||n.css.color),
      offset:{x,y},radius,spread,visible:true,blendMode:'NORMAL'}
  })
}
function paint(n,p){
  const c=n.css, bg='background-color', layers=split(c['background-image']||'none')
  p.fills=[]
  const base=solid(n,bg)
  if(base.opacity||base.var)p.fills.push(base)
  const sizes=split(c['background-size']||'auto')
  for(let i=layers.length-1;i>=0;i--){
    const l=layers[i]
    if(l==='none')continue
    if(l.startsWith('url(')){
      const fill=image(n,l.slice(4,-1).replace(/^["']|["']$/g,''),sizes[i%sizes.length])
      if(fill)p.fills.push(fill)
      if(c['background-repeat']!=='no-repeat'||['x','y'].some(k=>c['background-position-'+k]!=='50%'))
        limit(n,'background-image','centered image','position and repeat are not preserved', 'url(...)')
    }else if(/^(repeating-)?(linear|radial|conic)-gradient\(/.test(l)){
      try{p.fills.push(gradient(n,l))}catch(e){limit(n,'background-image','omitted gradient',e.message,l,'does not map')}
    }else limit(n,'background-image','omitted layer','unsupported paint',l,'does not map')
  }
  if(n.tag==='img'){
    const fill=image(n,n.attrs.src,c['object-fit'])
    if(fill)p.fills.push(fill)
  }
  p.inv.fills=inverse(n,n.tag==='img'?'src':layers[0]==='none'?bg:'background-image',p.fills.length>1)
  if(p.fills.length>1&&base.opacity)p.inv['fills.0']=inverse(n,bg)
  const weights=border(n), w=Math.max(...weights)
  if(w){
    const key='border-'+sides[weights.indexOf(w)]+'-'
    p.strokes=[solid(n,key+'color')]
    p.inv.strokes=inverse(n,key+'color')
    p.strokeAlign='INSIDE'
    p.strokesIncludedInLayout=true
    p.strokeWeight=w
    if(weights.some(x=>x!==w)) p.weights=weights
    if(weights.some((x,i)=>x&&c['border-'+sides[i]+'-color']!==c[key+'color']))limit(n,'border-color','used widest side','one stroke paint')
    const style=c[key+'style']
    if(style==='dashed')p.dashPattern=w<3?[3*w,2*w]:[2*w,w] // Blink's dash and gap ratios
    if(style&&style!=='solid')limit(n,key+'style',p.dashPattern?'uniform dashes':'solid','CSS stroke pattern unavailable',style,p.dashPattern?'approximates':'does not map')
  }
  const radii=['top-left','top-right','bottom-right','bottom-left'].map(k=>{
    const prop='border-'+k+'-radius', v=c[prop]||'0'
    if(/%| /.test(v))limit(n,prop,'circular px radius','fixed at this size')
    return px(v)*(v.split(' ')[0].endsWith('%')?Math.min(p.w,p.h)/100:1)
  })
  if(radii.some(Boolean))p.radii=radii
  const effects=shadows(n,'box-shadow')
  for(const k of ['filter','backdrop-filter'])if(c[k]&&c[k]!=='none'){
    if(/^blur\([^)]+\)$/.test(c[k]))effects.push({type:k==='filter'?'LAYER_BLUR':'BACKGROUND_BLUR',radius:px(c[k].slice(5)),visible:true})
    else limit(n,k,'omitted filter','only blur supported',c[k],'does not map')
  }
  if(effects.length)p.effects=effects
  if(+c.opacity<1)p.opacity=+c.opacity
  if(c['mix-blend-mode']&&c['mix-blend-mode']!=='normal')p.blendMode=c['mix-blend-mode'].toUpperCase().replaceAll('-','_')
  for(const k of ['overflow-x','overflow-y']){
    if(/hidden|clip|auto|scroll/.test(c[k]))p.clipsContent=true
    if(/auto|scroll/.test(c[k]))limit(n,k,'clipped viewport','scroll behavior not preserved')
  }
  if(c.visibility==='hidden'||c.display==='none')p.visible=false
  const matrix=c.transform?.match(/^matrix\(([^)]+)\)$/)?.[1].split(',').map(Number)
  if(matrix){
    const [a,b,x,d]=matrix
    if(Math.abs(a-d)+Math.abs(b+x)+Math.abs(a*a+b*b-1)<1e-5)
      p.rotation=-Math.atan2(b,a)*180/Math.PI
  }
  if(p.rotation!=null)limit(n,'transform','rotation at measured bounds','rotation origin and bounding box differ')
  for(const k of ['mask-image','clip-path','animation-name',...(p.rotation==null?['transform']:[])])if(c[k]&&c[k]!=='none')
    limit(n,k,'kept captured bounds','not reproduced by this probe',c[k],'does not map')
  if(px(c['transition-duration']))limit(n,'transition-duration','static state','no transitions',c['transition-duration'],'does not map')
  if(c['writing-mode']&&c['writing-mode']!=='horizontal-tb')limit(n,'writing-mode','horizontal text','no vertical typesetting',c['writing-mode'],'does not map')
}

const styles=['Thin','Extra Light','Light','Regular','Medium','Semi Bold','Bold','Extra Bold','Black']
function font(n){
  const c=n.css, family=(c['font-family']||'sans-serif').split(',')[0].trim().replace(/["']/g,'')
  let style=styles[Math.max(0,Math.min(8,Math.round((px(c['font-weight'])||400)/100)-1))]
  if(/italic|oblique/.test(c['font-style']))style=style==='Regular'?'Italic':style+' Italic'
  return {font:{family,style},size:px(c['font-size'])||16,lineHeight:px(c['line-height'])||'AUTO',
    letterSpacing:px(c['letter-spacing']),textCase:({uppercase:'UPPER',lowercase:'LOWER',capitalize:'TITLE'})[c['text-transform']]||'ORIGINAL',
    decoration:/underline/.test(c['text-decoration-line'])?'UNDERLINE':/line-through/.test(c['text-decoration-line'])?'STRIKETHROUGH':'NONE'}
}
function textItem(n,group){
  const runs=[]
  function flatten(owner,kids){
    for(const child of kids){
      if(child.text!=null)runs.push({owner,...child})
      else if(child.tag==='br')runs.push({owner,text:'\n'})
      else flatten(child,child.children)
    }
  }
  flatten(n,group)
  const preserve=/^(pre|break-spaces)/.test(n.css['white-space'])
  let chars='', lines=1
  const ranges=[], refs=[], boxes=[]
  for(const r of runs){
    let s=r.text
    if(!preserve&&(!chars||chars.endsWith(' ')))s=s.replace(/^ +/,'')
    if(!s)continue
    const range=[chars.length,chars.length+s.length]
    chars+=s
    refs.push({id:r.owner.id,range})
    if(r.owner!==n)ranges.push({range,...font(r.owner),fills:[solid(r.owner,'color')],inv:inverse(r.owner,'color')})
    if(r.box?.h)boxes.push(r.box)
    lines=Math.max(lines,r.lines||1)
  }
  if(!preserve)chars=chars.trimEnd()
  if(!chars)return
  for(const ref of refs)ref.range[1]=Math.min(ref.range[1],chars.length)
  const c=n.css, f=font(n), lh=+f.lineHeight||f.size*1.2
  const min=k=>Math.min(...boxes.map(b=>b[k])), max=(k,d)=>Math.max(...boxes.map(b=>b[k]+b[d]))
  const pad=edge(n,'padding').map((v,i)=>v+border(n)[i])
  const width=n.box.w-pad[1]-pad[3]
  lines=Math.max(lines,chars.split('\n').length,boxes.length?1+Math.round((max('y','h')-min('y')-boxes[0].h)/lh):1)
  const clamp=px(c['-webkit-line-clamp'])||(c['text-overflow']==='ellipsis'?1:0)
  const wrap=lines>1||!!clamp
  const anonymousRow=/flex/.test(c.display)&&!c['flex-direction']?.startsWith('column')
  const box={x:boxes.length?min('x'):n.box.x+pad[3],y:boxes.length?min('y')-(lh-boxes[0].h)/2:n.box.y+pad[0],
    w:(!wrap||anonymousRow)&&boxes.length?max('x','w')-min('x'):width,h:lh*(clamp?Math.min(lines,clamp):lines)}
  const p=node(n,'TEXT','merged-text',chars.slice(0,48),box)
  stats.text++
  p.snapshotNodes=refs.filter(r=>r.range[1]>r.range[0])
  p.text={chars,...f,ranges:ranges.filter(r=>r.range[1]>r.range[0]),align:({center:'CENTER',right:'RIGHT',end:'RIGHT',justify:'JUSTIFIED'})[c['text-align']]||'LEFT',
    textAutoResize:wrap?'HEIGHT':'WIDTH_AND_HEIGHT'}
  if(clamp)Object.assign(p.text,{truncation:'ENDING',maxLines:clamp})
  p.sizingH=wrap?(anonymousRow?'FIXED':'FILL'):'HUG'
  p.sizingV='HUG'
  p.fills=[solid(n,'color')]
  p.inv.fills=inverse(n,'color')
  p.inv.chars=inverse(n,n.generated?'content':n.tag==='input'?'value':'text',refs.length>1)
  for(const [field,key] of Object.entries({fontName:'font-family',fontSize:'font-size',lineHeight:'line-height',letterSpacing:'letter-spacing',textCase:'text-transform',textDecoration:'text-decoration-line',textAlignHorizontal:'text-align'}))
    if(authored(n,key))p.inv[field]=inverse(n,key,field==='fontName'||field==='lineHeight'&&!/px$/.test(authored(n,key)))
  if(c['text-shadow']&&c['text-shadow']!=='none')p.effects=shadows(n,'text-shadow')
  if(f.lineHeight==='AUTO'||/^[\d.]+$/.test(authored(n,'line-height')))limit(n,'line-height',String(f.lineHeight),'font metrics or unitless ratio may change')
  return {p,n:{id:n.id,box,css:{},paint:0},margin:[0,0,0,0]}
}
function tracks(n,key){
  const k='grid-template-'+key
  const clean=s=>split((s||'').replace(/\[[^\]]+\]/g,''),' ').filter(t=>t!=='none')
  const used=clean(n.css[k]).map(px), specs=[]
  const raw=authored(n,k)||''
  for(const s of clean(raw)){
    if(!s.startsWith('repeat(')){specs.push(s);continue}
    const [count,pattern]=split(s.slice(7,-1))
    if(count.startsWith('auto-')){
      // auto-fit reports the empty tracks it collapsed as trailing 0px tracks
      if(count==='auto-fit')while(used.length>1&&!used.at(-1))used.pop()
      limit(n,k,'fixed count of '+used.length,'CSS reflows at other widths')
      return used.map(()=>({type:'FLEX',value:1}))
    }
    for(let i=0;i<+count;i++)specs.push(...clean(pattern))
  }
  let intrinsic=false, fixed=false
  const result=Array.from({length:Math.max(1,used.length,specs.length)},(_,i)=>{
    const t=specs[i]||'auto'
    if(t.endsWith('fr'))return {type:'FLEX',value:px(t)}
    if(/^(auto|min-content|max-content)$/.test(t)){intrinsic=true;return {type:'HUG',value:used[i]||0}}
    if(!t.endsWith('px'))fixed=true
    return {type:'FIXED',value:t.endsWith('px')?px(t):used[i]}
  })
  if(intrinsic)limit(n,k,'HUG','intrinsic track sizing differs',raw||'auto')
  if(fixed)limit(n,k,'FIXED','unsupported track expression')
  return result
}
function grid(n,l,flow){
  l.cols=tracks(n,'columns');l.rows=tracks(n,'rows')
  if(/column|dense/.test(n.css['grid-auto-flow']))limit(n,'grid-auto-flow','explicit anchors','placement algorithm unavailable')
  const areas=[...(authored(n,'grid-template-areas')||n.css['grid-template-areas']||'').matchAll(/["']([^"']+)["']/g)].map(m=>m[1].trim().split(/\s+/))
  function starts(key,side,axis,gap){
    let at=n.box[axis]+edge(n,'padding')[side]+border(n)[side]
    return split((n.css['grid-template-'+key]||'').replace(/\[[^\]]+\]/g,''),' ').map(v=>{
      const start=at;at+=px(v)+gap;return start
    })
  }
  const xs=starts('columns',3,'x',l.gridColumnGap), ys=starts('rows',0,'y',l.gridRowGap)
  const occupied=new Set(), count=l.cols.length
  let cursor=0
  for(const item of flow){
    const {n:child,p}=item
    function axis(key,list,coord,length){
      const get=end=>authored(child,'grid-'+key+'-'+end)||child.css['grid-'+key+'-'+end]||'auto'
      const a=get('start'), b=get('end'), hits=[]
      areas.forEach((row,y)=>row.forEach((name,x)=>{if(name===a)hits.push(key==='row'?y:x)}))
      if(hits.length)return [Math.min(...hits),Math.max(...hits)-Math.min(...hits)+1,true]
      const line=v=>Number(v)<0?length+1+Number(v):Number(v)-1
      const span=px((a+' '+b).match(/span\s+(\d+)/)?.[1])||1
      if(+a)return [line(a),+b?line(b)-line(a):span,true]
      if(+b)return [line(b)-span,span,true]
      if([a,b].some(s=>s!=='auto'&&!s.startsWith('span ')))limit(child,'grid-'+key,'used track position','named grid line',a+' / '+b)
      const pos=child.box[coord]-item.margin[coord==='x'?3:0]
      return [Math.max(0,list.findLastIndex(v=>v<=pos+.5)),span,false]
    }
    const [col,cs,explicitX]=axis('column',xs,'x',count),[row,rs,explicitY]=axis('row',ys,'y',l.rows.length)
    while(occupied.has(cursor))cursor++
    if(!explicitX&&!explicitY&&row*count+col!==cursor)
      limit(child,'grid-auto-flow','froze auto placement','differs from row-major',n.css['grid-auto-flow']||'row')
    for(let i=0;i<rs;i++)for(let j=0;j<cs;j++)occupied.add((row+i)*count+col+j)
    const alignment=key=>{
      const self=child.css[key+'-self']
      const value=self&&self!=='auto'?self:n.css[key+'-items']
      return ({center:'CENTER',start:'MIN',end:'MAX','flex-start':'MIN','flex-end':'MAX'})[value]
    }
    p.grid={row,col,cs,rs,h:alignment('justify'),v:alignment('align')}
    if(cs>1)p.sizingH='FILL'
    if(rs>1)p.sizingV='FILL'
  }
}
function spacing(n,p,base='padding',values=edge(n,base)){
  sides.forEach((s,i)=>{
    const field='padding'+cap(s)
    p.layout[field]=values[i]
    if(values[i]||authored(n,base+'-'+s))p.inv[field]=inverse(n,base+'-'+s,values[i]!==edge(n,base)[i])
  })
}
function wrap(item,kind){
  const {p,n,margin}=item, m=kind==='margin'?margin:[0,0,0,0]
  const q=node(n,'FRAME','wrapper',kind)
  stats.wrappers++
  q.w+=m[1]+m[3];q.h+=m[0]+m[2]
  q.layout={mode:'VERTICAL'}
  q.children=[p]
  for(const key of ['sizingH','sizingV','grid','layoutPositioning']){q[key]=p[key];delete p[key]}
  for(const [key,delta] of [['width',m[1]+m[3]],['height',m[0]+m[2]]]){
    q.inv[key]=inverse(n,key,!!delta||!p.inv[key]?.exact)
  }
  p.sizingH=p.sizingV='FILL'
  q.x=p.x-m[3];q.y=p.y-m[0];p.x=m[3];p.y=m[0]
  if(kind==='margin')spacing(n,q,'margin',m)
  else Object.assign(q,{strokes:[solid(n,'outline-color')],strokeAlign:'OUTSIDE',strokeWeight:px(n.css['outline-width']),radii:p.radii})
  limit(n,kind,'added wrapper',kind==='margin'?'Figma lacks margins':'outside stroke ignores offset',kind==='margin'?m.join(' '):n.css['outline-style'])
  item.p=q
}
function childSize(item,l,parent,grow){
  const {n,p}=item,c=n.css
  if(p.type==='TEXT'||p.layoutPositioning)return
  const flex=/flex/.test(parent.css.display), grid=l.mode==='GRID', row=l.mode==='HORIZONTAL'
  for(const [key,field,h] of [['width','sizingH',true],['height','sizingV',false]]){
    const v=authored(n,key)||'auto', main=row===h
    const self=grid&&h?'justify':'align'
    const align=c[self+'-self']&&c[self+'-self']!=='auto'?c[self+'-self']:parent.css[self+'-items']||'normal'
    const stretch=(grid||flex&&!main)&&/normal|stretch/.test(align)
    if(main&&flex&&+c['flex-grow']>0){
      const size=h?p.w:p.h
      const clamp=['min-','max-'].some(prefix=>/px$/.test(c[prefix+key])&&Math.abs(px(c[prefix+key])-size)<.01)
      if(grow&&!clamp&&/^0(?:px|%)?$/.test(c['flex-basis']))p[field]='FILL'
      else limit(n,'flex-grow','FIXED','clamped size, unequal grow or nonzero basis')
    }else if(main&&flex&&c['flex-basis']&&c['flex-basis']!=='auto'){
      limit(n,'flex-basis','FIXED','flex basis cannot be represented')
    }else if(v==='100%' && (!main||!flex) || v==='auto'&&(stretch||!grid&&!flex&&h&&!/^inline/.test(c.display)&&!['button','img','input','svg'].includes(n.tag))){
      p[field]='FILL'
    }else if(p.layout&&/^(auto|fit-content|max-content)$/.test(v)&&p.children.some(x=>!x.layoutPositioning)){
      p[field]='HUG'
    }
    if(/%|vw|vh|content/.test(v))limit(n,key,p[field],'sizing at capture width')
  }
  if(flex&&c['align-self']&&!['auto','stretch'].includes(c['align-self']))limit(n,'align-self','parent alignment','no individual alignment')
}

function pseudo(n,key){
  const a=n[key]
  if(!a)return
  const text=a.content.replace(/^["']|["']$/g,'').replace(/\\(["'\\])/g,'$1')
  if(!a.box)limit(n,'content','in-flow generated layer','pseudo-element has no DOM range',a.content)
  const box=a.box||{x:n.box.x,y:n.box.y,w:n.box.w,h:px(a.css['line-height'])}
  return {...a,box,id:n.id,tag:'::'+key,generated:'::'+key,children:[{text,lines:1}]}
}
function inline(n){
  return n.text!=null||n.css.display==='inline'&&!n.svg&&!n.before&&!n.after&&!['img','input'].includes(n.tag)&&n.children.every(inline)
}
function items(n,block){
  const out=[]
  let group=[]
  function flush(){
    if(group.length){
      const item=textItem(n,group)
      if(item)out.push(item)
      group=[]
    }
  }
  const kids=n.tag==='input'?[{text:n.value||''}]:n.children||[]
  for(const child of [pseudo(n,'before'),...kids,pseudo(n,'after')]){
    if(!child)continue
    if(child.text!=null||block&&!child.generated&&inline(child)){group.push(child);continue}
    flush()
    const p=build(child)
    if(/^(absolute|fixed|sticky)$/.test(child.css.position)){
      p.layoutPositioning='ABSOLUTE'
      limit(child,'position','absolute offset','frozen at snapshot position')
    }
    out.push({n:child,p,margin:edge(child,'margin')})
  }
  flush()
  for(const {p,n:child} of out){p.x=child.box.x-n.box.x;p.y=child.box.y-n.box.y}
  return out
}
function blockMargins(n,p,flow){
  if(!flow.length)return
  const m=flow.map(x=>x.margin), last=flow.at(-1)
  const gaps=flow.slice(1).map(({p},i)=>p.y-flow[i].p.y-flow[i].p.h)
  const fold=gaps[0]>0&&gaps.every(g=>Math.abs(g-gaps[0])<.1)
  if(fold){
    p.layout.itemSpacing=gaps[0]
    const ids=flow.flatMap(({n},i)=>['margin-top','margin-bottom'].flatMap((k,j)=>
      (j?i<flow.length-1:i>0)&&px(n.css[k])?[n.declared?.[k]?.declId].filter(Boolean):[]))
    p.inv.itemSpacing={css:'margin',declId:[...new Set(ids)],ambiguous:true}
    limit(n,'margin','itemSpacing','collapsed sibling margins',gaps[0])
  }
  // Assign each collapsed gap once, to the side that supplied it.
  const first=m[0][0], end=m.at(-1)[2]
  m[0][0]=Math.min(first,Math.max(0,flow[0].p.y-p.layout.paddingTop-border(n)[0]))
  m.at(-1)[2]=Math.min(end,Math.max(0,p.h-last.p.y-last.p.h-p.layout.paddingBottom-border(n)[2]))
  gaps.forEach((g,i)=>{
    const above=m[i][2]>m[i+1][0]
    m[i][2]=!fold&&above?Math.max(0,g):0
    m[i+1][0]=!fold&&!above?Math.max(0,g):0
  })
}
const align=s=>({center:'CENTER',end:'MAX','flex-end':'MAX','space-between':'SPACE_BETWEEN',baseline:'BASELINE'})[s]||'MIN'
function build(n){
  const c=n.css
  const p=node(n,n.svg?'SVG':n.tag==='img'?'RECTANGLE':'FRAME',n.svg?'vector':n.generated?'generated':'direct',label(n))
  for(const k of ['width','height']){
    p.inv[k]=inverse(n,k,c['box-sizing']==='content-box'&&(edge(n,'padding').some(Boolean)||border(n).some(Boolean)))
    for(const s of ['min','max'])if(/px$/.test(c[s+'-'+k]))p[s+cap(k)]=px(c[s+'-'+k])
  }
  if(n.svg){p.svg=n.svg;return p}
  paint(n,p)
  if(n.tag==='input')limit(n,'type','value as text','native control',n.attrs?.type||'text')
  const flex=/flex/.test(c.display), isGrid=/grid/.test(c.display), block=!flex&&!isGrid
  const row=flex&&!c['flex-direction']?.startsWith('column'), reverse=flex&&c['flex-direction']?.endsWith('reverse')
  const all=items(n,block)
  const flow=all.filter(x=>!x.p.layoutPositioning&&x.p.visible!==false)
  const z=x=>x.n.paint??px(x.n.css['z-index'])
  let frozen=false
  function freeze(child,k){
    frozen=true
    limit(n,k,'froze parent at child boxes','auto layout would change flow or paint order',authored(child,k)||child.css[k])
  }
  for(const [i,item] of flow.entries()){
    const {n:child,margin}=item
    if(i&&z(flow[i-1])>z(item))freeze(z(item)<0?child:flow[i-1].n,'z-index')
    const neg=margin.findIndex(v=>v<0)
    if(neg>=0)freeze(child,'margin-'+sides[neg])
    if(block&&child.css.float&&child.css.float!=='none')freeze(child,'float')
    if(block&&flow.length>1&&/^inline/.test(child.css.display)&&!child.generated)freeze(child,'display')
    if(block&&i&&item.p.y<flow[i-1].p.y+flow[i-1].p.h-.5&&neg<0)freeze(child,'display')
    if(child.css.position==='relative'&&sides.some(s=>px(child.css[s])))freeze(child,'position')
  }
  p.children=[]
  if(frozen){
    stats.frozenParents++
    p.layout=null
    all.sort((a,b)=>z(a)-z(b))
    for(const {p:q} of all){q.sizingH=q.sizingV='FIXED';q.layoutPositioning='ABSOLUTE'}
  }else if(!all.length&&!flex&&!isGrid)p.layout=null
  else{
    const l=p.layout={mode:isGrid?'GRID':row?'HORIZONTAL':'VERTICAL'}
    spacing(n,p)
    function gap(field,k){
      l[field]=px(c[k])
      if(authored(n,k)||l[field])p.inv[field]=inverse(n,k)
    }
    if(flex||isGrid){
      const order=x=>px(x.n.css.order)
      if(reverse||flow.some(order)){
        all.sort((a,b)=>order(a)-order(b))
        if(reverse)all.reverse()
        limit(n,reverse?'flex-direction':'order','reordered layers','visual order differs from DOM',reverse?c['flex-direction']:flow.map(order))
      }
    }
    if(flex){
      gap('itemSpacing',row?'column-gap':'row-gap')
      l.primaryAxisAlignItems=align(c['justify-content'])
      l.counterAxisAlignItems=align(c['align-items'])
      if(c['flex-wrap']?.startsWith('wrap')){
        l.layoutWrap='WRAP'
        gap('counterAxisSpacing',row?'row-gap':'column-gap')
      }
      if(/around|evenly/.test(c['justify-content'])&&flow.length>1){
        const [a,b]=flow.map(x=>x.p)
        l.itemSpacing=row?b.x-a.x-a.w:b.y-a.y-a.h
        l[row?'paddingLeft':'paddingTop']=(row?a.x:a.y)-border(n)[row?3:0]
        p.inv.itemSpacing=inverse(n,'justify-content',true)
        limit(n,'justify-content','fixed leading inset and spacing','distribution depends on available space')
      }
    }else if(isGrid){
      gap('gridColumnGap','column-gap');gap('gridRowGap','row-gap')
    }else{
      blockMargins(n,p,flow)
      if(flow.length===1&&flow[0].p.type==='TEXT')l.counterAxisAlignItems=align(c['text-align'])
    }
    // Positioned children paint above in-flow siblings (below them for a negative z-index).
    const layer=x=>x.p.layoutPositioning?z(x)<0?-1:1:0
    all.sort((a,b)=>layer(a)-layer(b)||(layer(a)?z(a)-z(b):0))
    const grow=new Set(flow.map(x=>px(x.n.css['flex-grow'])).filter(Boolean)).size===1
    for(const item of flow)childSize(item,l,n,grow)
    if(isGrid)grid(n,l,flow)
    for(const item of flow){
      if(px(item.n.css['outline-width']))wrap(item,'outline')
      if(item.margin.some(Boolean))wrap(item,'margin')
    }
    if(all.some(x=>x.p.layoutPositioning))all.sort((a,b)=>z(a)-z(b))
  }
  p.children=all.map(x=>x.p)
  return p
}
const root=build(snap.root)
function finalize(p){
  if(p.layout){
    stats.autoLayout++
    if(p.layout.mode==='GRID')stats.grid++
    const flow=p.children.filter(q=>!q.layoutPositioning)
    for(const field of ['sizingH','sizingV']){
      if(p[field]==='HUG'&&flow.length&&flow.every(q=>q[field]==='FILL')){
        p[field]='FIXED'
        limits.push({node:p.snapshotNodes[0],property:field==='sizingH'?'width':'height',css:'auto',
          tier:'approximates',did:'FIXED',why:'all children fill this axis'})
      }
    }
  }
  p.children?.forEach(finalize)
}
finalize(root)
console.log(JSON.stringify({v:'agnt.figma/1',name:snap.name,snapshotHash:hash(raw),vars,images,root,limits,stats}))
