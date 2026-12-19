async function read(root) {
  const rows=[]
  function compact(value) {
    if (value === figma.mixed) return 'mixed'
    if (typeof value === 'number') return Math.round(value*1e4)/1e4
    if (!value || typeof value !== 'object') return value
    if (Array.isArray(value)) return value.map(compact)
    if (['r','g','b'].every(k=>typeof value[k]==='number')) {
      const hex='#'+['r','g','b'].map(k=>Math.round(255*value[k]).toString(16).padStart(2,'0')).join('')
      return value.a == null || value.a===1 ? hex : {hex,opacity:compact(value.a)}
    }
    const obj={}
    for (const [k,v] of Object.entries(value)) {
      if (v==null || (k==='opacity' && v===1) || (k==='visible' && v===true)) continue
      const x=compact(v)
      if (x && typeof x==='object' && !Object.keys(x).length) continue
      obj[k]=x
    }
    return obj
  }
  function fields(n,keys) {
    const obj={}
    for (const k of keys.split(' ')) if (k in n) obj[k]=n[k]
    return obj
  }
  async function visit(n) {
    const ch='children' in n ? n.children : []
    const r={id:n.id,p:n.parent?.id,ch:ch.map(x=>x.id),t:n.type,n:n.name,v:n.visible===false?false:undefined,
      w:n.width,h:n.height,x:n.x,y:n.y,rot:n.rotation||undefined,op:n.opacity===1?undefined:n.opacity,
      blend:n.blendMode==='PASS_THROUGH'?undefined:n.blendMode,clip:n.clipsContent||undefined,
      fills:n.fills,strokes:n.strokes,effects:n.effects,bv:n.boundVariables,annotations:n.annotations}
    if (n.constraints && (n.constraints.horizontal!=='MIN'||n.constraints.vertical!=='MIN')) r.constraints=n.constraints
    if (n.layoutMode && n.layoutMode!=='NONE') {
      r.lay={mode:n.layoutMode,...fields(n,'paddingTop paddingRight paddingBottom paddingLeft strokesIncludedInLayout')}
      if (n.layoutMode==='GRID') r.grid=fields(n,'gridColumnCount gridRowCount gridColumnSizes gridRowSizes gridColumnGap gridRowGap')
      else Object.assign(r.lay,fields(n,'itemSpacing counterAxisSpacing layoutWrap primaryAxisAlignItems counterAxisAlignItems counterAxisAlignContent itemReverseZIndex'))
      for (const [k,v] of Object.entries(r.lay)) if ([0,false,'MIN','NO_WRAP','AUTO'].includes(v)) delete r.lay[k]
    }
    if (n.parent?.layoutMode==='GRID') r.grid={...r.grid,...fields(n,'gridColumnAnchorIndex gridRowAnchorIndex gridColumnSpan gridRowSpan gridChildHorizontalAlign gridChildVerticalAlign')}
    if (n.layoutSizingHorizontal) r.sz=[n.layoutSizingHorizontal,n.layoutSizingVertical]
    if (n.layoutPositioning==='ABSOLUTE') r.pos=n.layoutPositioning
    Object.assign(r,fields(n,'minWidth maxWidth minHeight maxHeight'))
    if (n.strokes?.length) r.stroke=fields(n,'strokeAlign strokeWeight strokeTopWeight strokeRightWeight strokeBottomWeight strokeLeftWeight dashPattern')
    const radii=['topLeft','topRight','bottomRight','bottomLeft'].map(k=>n[k+'Radius'])
    if (radii.some(Boolean)) r.radii=radii
    if (n.type==='TEXT') {
      const segs=n.getStyledTextSegments(['fontName','fontSize','textCase','textDecoration','letterSpacing','lineHeight','fills','textStyleId','fillStyleId'])
      r.text={chars:n.characters,segs:segs.map(({characters,...s})=>s),
        ...fields(n,'textAlignHorizontal textAlignVertical textAutoResize textTruncation maxLines')}
    }
    if (n.type==='INSTANCE') {
      const component=await n.getMainComponentAsync()
      r.component=component?.id
      r.overrides=n.overrides
    }
    if (['INSTANCE','COMPONENT'].includes(n.type)) r.variant=n.variantProperties
    r.pd={}
    for (const key of ['p','x','r']) {
      try { r.pd[key]=n.getSharedPluginData('agnt',key)||undefined }
      catch (e) { r.pd.error=String(e) }
    }
    if (n===root) {
      try {
        const id=n.getSharedPluginData('agnt','c')
        if (id) {
          const collection=await figma.variables.getVariableCollectionByIdAsync(id)
          r.vars={}
          for (const vid of collection.variableIds) {
            const v=await figma.variables.getVariableByIdAsync(vid)
            r.vars[vid]={name:v.name,values:v.valuesByMode}
          }
        }
      } catch (e) { r.variableError=String(e) }
    }
    rows.push(compact(r))
    for (const child of ch) await visit(child)
  }
  await visit(root)
  return rows
}
