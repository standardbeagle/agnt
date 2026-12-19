import { mkdir, writeFile } from 'node:fs/promises'
import { parse, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const [, , out, ...files] = process.argv
if (!files.length) throw Error('node capture.mjs <outdir> <file.html>...')
const { chromium } = await import(process.env.PW || 'playwright-core')
await mkdir(out, { recursive: true })
const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined })
try {
  for (const file of files) {
    const name = parse(file).name
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 })
    await page.goto(pathToFileURL(file).href)
    await page.evaluate(async () => {
      await document.fonts.ready
      await Promise.all([...document.images].map(img => img.decode()))
    })
    const snap = await page.evaluate(snapshot, name)
    await page.locator('body').screenshot({ path: join(out, name + '.png') })
    await writeFile(join(out, name + '.json'), JSON.stringify(snap))
    await page.close()
  }
} finally { await browser.close() }

function snapshot(name) {
  const sides = ['top','right','bottom','left']
  const props = new Set(('display visibility position float z-index order box-sizing width height min-width max-width min-height max-height ' +
    'flex-direction flex-wrap flex-grow flex-shrink flex-basis align-items align-self justify-content justify-items justify-self row-gap column-gap ' +
    'grid-template-rows grid-template-columns grid-template-areas grid-auto-flow grid-row-start grid-row-end grid-column-start grid-column-end ' +
    'background-color background-image background-size background-repeat background-position-x background-position-y object-fit box-shadow ' +
    'outline-width outline-offset outline-color outline-style filter backdrop-filter opacity mix-blend-mode overflow-x overflow-y transform clip-path mask-image ' +
    'content color font-family font-size font-style font-weight line-height letter-spacing text-align text-decoration-line text-transform text-shadow text-overflow -webkit-line-clamp white-space writing-mode animation-name transition-duration').split(' '))
  for (const s of sides) for (const p of [s,'margin-'+s,'padding-'+s,'border-'+s+'-width','border-'+s+'-color','border-'+s+'-style']) props.add(p)
  for (const c of ['top-left','top-right','bottom-right','bottom-left']) props.add('border-'+c+'-radius')

  function split(s, sep) {
    const out = []
    let q, depth = 0, start = 0
    for (let i = 0; i < s.length; i++) {
      const c = s[i]
      if (c === '\\') i++
      else if (q) { if (c === q) q = null }
      else if ('"\''.includes(c)) q = c
      else if ('[({'.includes(c)) depth++
      else if ('])}'.includes(c)) depth--
      else if (!depth && c === sep) { out.push(s.slice(start,i)); start = i+1 }
    }
    return out.concat(s.slice(start)).map(x => x.trim()).filter(Boolean)
  }
  const compare = (a,b) => a.reduce((v,x,i) => v || x-b[i],0)
  function specificity(s) {
    const score = [0,0,0]
    s = s.replace(/\[[^\]]*\]/g,'.attr')
    while (/:(is|where|not|has)\(/.test(s)) {
      const m = /:(is|where|not|has)\(/.exec(s)
      let end = m.index+m[0].length, depth = 1
      const start = end
      while (end < s.length && depth) {
        const c = s[end++]
        depth += (c === '(') - (c === ')')
      }
      if (m[1] !== 'where') split(s.slice(start,end-1),',').map(specificity).sort(compare).at(-1)?.forEach((v,i) => score[i]+=v)
      s = s.slice(0,m.index)+s.slice(end)
    }
    for (const t of s.replace(/\([^)]*\)/g,'').match(/(?:#|\.|::?)?[\w-]+/g)||[])
      score[t.startsWith('#') ? 0 : /^[.:]/.test(t) && !t.startsWith('::') ? 1 : 2]++
    return score
  }

  const rules = [], customProps = [], scratch = document.createElement('div').style
  const ref = v => /var\(\s*(--[\w-]+)/.exec(v)?.[1]
  function rule(style,selector,index,inline=false) {
    const pseudo = selector.match(/::?(before|after)$/)?.[1]
    const test = pseudo ? selector.replace(/::?(before|after)$/,'') || '*' : selector
    const entries = []
    // Reparse each serialized declaration separately. CSSOM exposes empty longhands
    // for shorthands pending var() substitution.
    for (const raw of split(style.cssText,';')) {
      const p = raw.slice(0,raw.indexOf(':')).trim()
      scratch.cssText = raw
      const value = raw.slice(raw.indexOf(':')+1).replace(/\s*!important\s*$/i,'').trim()
      const declId = index+':'+selector+':'+p
      const rank = [+!!scratch.getPropertyPriority(p), +inline, ...specificity(selector), rules.length, entries.length]
      if (p.startsWith('--')) {
        const token = {name:p,value,declId,selector}
        customProps.push(token)
        entries.push({p,value,declId,rank,token})
      } else for (const key of scratch) if (props.has(key))
        entries.push({p:key,value:ref(value) ? value : scratch.getPropertyValue(key) || value,declId,rank})
    }
    return {entries,pseudo,test}
  }
  ;[...document.styleSheets].forEach((sheet,i) => {
    if (sheet.disabled || sheet.media.mediaText && !matchMedia(sheet.media.mediaText).matches) return
    let j = 0
    function walk(list, active) {
      for (const r of list) {
        const index = i+':'+j++
        if (r instanceof CSSStyleRule && active)
          for (const s of split(r.selectorText,',')) rules.push(rule(r.style,s,index))
        else if (r.cssRules) walk(r.cssRules,active && (!(r instanceof CSSMediaRule) || matchMedia(r.conditionText).matches)
          && (!(r instanceof CSSSupportsRule) || CSS.supports(r.conditionText)))
      }
    }
    walk(sheet.cssRules,true)
  })
  const ctx = document.createElement('canvas').getContext('2d')
  function resolve(token, scope, computed) {
    const {name,value} = token
    let v = computed?.getPropertyValue(name).trim() || value
    if (/^var\(\s*--[\w-]+\s*\)$/.test(value)) token.aliasOf = scope[ref(value)]?.declId
    token.kind = /^-?[\d.]+px$/.test(v) ? 'px' : CSS.supports('color',v) && !ref(v) ? 'color' : 'other'
    if (token.kind === 'color') { ctx.fillStyle = v; v = ctx.fillStyle }
    token.resolved = v
  }
  function cascade(el,id,parent={},pseudo) {
    const c = getComputedStyle(el,pseudo && '::'+pseudo)
    const css = Object.fromEntries([...props].map(k => [k,c.getPropertyValue(k)]))
    const win = {}, scope = {...parent.scope}, declared = {}
    function apply({entries}) {
      for (const d of entries) if (!win[d.p] || compare(d.rank,win[d.p].rank)>=0) win[d.p]=d
    }
    for (const r of rules) if (pseudo === r.pseudo && el.matches(r.test)) apply(r)
    if (!pseudo && el.style?.length) apply(rule(el.style,'@'+id,'inline:'+id,true))
    for (const d of Object.values(win)) if (d.token) scope[d.p] = d
    for (let {p,value,declId,token} of Object.values(win)) {
      if (token) {
        if (!token.kind) {
          resolve(token,scope,c)
          token.varDecl=scope[ref(value)]?.declId
        }
        continue
      }
      // `border: 1px solid var(--line)`: the one var() in a mixed shorthand feeds the longhand of its own type
      const refs = split(value,' ').filter(v => /^var\(/.test(v))
      if (refs.length === 1 && refs[0] !== value) {
        const t = scope[ref(refs[0])]?.token
        if (t && !t.kind) resolve(t,scope,c)
        if (t && (/color$/.test(p) ? 'color' : /width$/.test(p) ? 'px' : '') === t.kind) value = refs[0]
      }
      declared[p] = {value,declId,varDecl:scope[ref(value)]?.declId}
    }
    for (const p of ['color','font-family']) {
      const prev = parent.declared?.[p]
      if (prev && (!declared[p] || /^(inherit|unset)$/.test(declared[p].value)) && css[p] === parent.css[p])
        declared[p] = {...prev,inheritedFrom:prev.inheritedFrom || parent.id}
    }
    const paint = css.position !== 'static' || /flex|grid/.test(parent.css?.display) ? +css['z-index'] || 0 : 0
    return {id,css,declared,scope,paint,content:c.content}
  }
  const origin = document.body.getBoundingClientRect()
  const box = r => ({x:r.x-origin.x,y:r.y-origin.y,w:r.width,h:r.height})
  function absolute(el,c) {
    if (c.position !== 'absolute') return null
    while (el && getComputedStyle(el).position === 'static' && getComputedStyle(el).transform === 'none') el=el.parentElement
    const r = el ? box(el.getBoundingClientRect()) : {x:-origin.x,y:-origin.y}
    const px = k => parseFloat(c[k]) || 0
    const size = (k,a,b) => px(k)+(c['box-sizing']==='border-box'?0:
      px('padding-'+a)+px('padding-'+b)+px('border-'+a+'-width')+px('border-'+b+'-width'))
    const w=size('width','left','right'), h=size('height','top','bottom')
    const x=r.x+(el?.clientLeft||0)+(c.left==='auto'?(el?.clientWidth??innerWidth)-px('right')-w-px('margin-right'):px('left')+px('margin-left'))
    const y=r.y+(el?.clientTop||0)+(c.top==='auto'?(el?.clientHeight??innerHeight)-px('bottom')-h-px('margin-bottom'):px('top')+px('margin-top'))
    return {x,y,w,h}
  }
  let seq=0
  function visit(el,parent) {
    const state = cascade(el,'n'+(++seq),parent)
    const {id,css,declared,paint}=state
    const attrs = {}
    for (const k of ['data-component','data-testid','src','alt','type']) if(el.hasAttribute(k)) attrs[k]=el.getAttribute(k)
    const n={id,tag:el.localName,idAttr:el.id,classes:[...el.classList],attrs,box:box(el.getBoundingClientRect()),css,declared,paint,children:[]}
    if(n.tag==='svg') {
      const svg=el.cloneNode(true)
      const defs=document.createElementNS(svg.namespaceURI,'defs')
      const seen=new Set([...svg.querySelectorAll('[id]')].map(x=>x.id))
      function include(tree) {
        for(const use of tree.querySelectorAll('use')) {
          const href=use.getAttribute('href')||use.getAttribute('xlink:href')
          if(!href?.startsWith('#')||seen.has(href.slice(1)))continue
          const source=document.getElementById(href.slice(1))
          if(!source)throw Error('Missing SVG reference '+href)
          seen.add(source.id)
          include(source)
          defs.append(source.cloneNode(true))
        }
      }
      include(svg)
      if(defs.childNodes.length)svg.prepend(defs)
      n.svg=svg.outerHTML.replace(/currentColor/gi,css.color)
      return n
    }
    if(n.tag==='input') n.value=el.value
    for(const key of ['before','after']) {
      const {css,declared,content,paint}=cascade(el,id,state,key)
      if(content && !['none','normal'].includes(content)) n[key]={css,declared,content,paint,box:absolute(el,css)}
    }
    for(const child of el.childNodes) {
      if(child.nodeType===1) n.children.push(visit(child,state))
      if(child.nodeType!==3) continue
      const range=document.createRange()
      range.selectNodeContents(child)
      const lines=new Set([...range.getClientRects()].map(r=>r.top)).size
      const text=/^(pre|break-spaces)/.test(css['white-space']) ? child.data : child.data.replace(/[ \t\r\n\f]+/g,' ')
      n.children.push({text,box:box(range.getBoundingClientRect()),lines,paint:0})
    }
    return n
  }
  const root=visit(document.body,cascade(document.documentElement,'n0'))
  for(const t of customProps) if(!t.kind) resolve(t,{})
  return {name,width:origin.width,height:origin.height,root,customProps}
}
