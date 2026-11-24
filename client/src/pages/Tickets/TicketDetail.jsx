import { useState, useRef, useEffect } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ticketApi } from '../../services/api'
// Les listes deroulantes lisent les referentiels par l'adaptateur : meme
// table que l'onglet Usines / Marques, meme filtre `active = true`.
import { registriesApi } from '../../services/registriesApi'
// Les ecritures de ligne passent par l'adaptateur : couche API (ecriture,
// audit et titre dans UNE transaction) ou l'enchainement de trois requetes
// qu'on faisait ici, selon VITE_API_AREAS.
import { linesApi, occurrenceHistoryApi } from '../../services/linesApi'
import { supabase } from '../../services/supabase'
import { usersApi } from '../../services/usersApi'
import { PageHeader, Spinner, StatusBadge } from '../../components/ui'
import { usePermissions } from '../../hooks/usePermissions'
import { useThemeStore } from '../../store/themeStore'
import { normalizeMediaFile, isVideoFile, isVideoMedia, isImageMedia, MAX_VIDEO_BYTES, MAX_VIDEO_MB } from '../../utils/media'
import { formatDate, formatDateTime } from '../../utils/date'
import { useCategories, useDepartments } from '../../hooks/useTaxonomy'
import toast from 'react-hot-toast'

const STATUS_OPTS = ['not_started','service_desk','sd_waiting_info','quality_meeting','completed','cancelled']
const STATUS_CLR_LIGHT = {
  not_started:     { bg:'#f3f4f6', color:'#6b7280' },
  service_desk:    { bg:'#E6F1FB', color:'#0C447C' },
  sd_waiting_info: { bg:'#EEF2FF', color:'#3730A3' },
  quality_meeting: { bg:'#FAEEDA', color:'#633806' },
  completed:       { bg:'#eaf3de', color:'#27500a' },
  cancelled:       { bg:'#fcebeb', color:'#791f1f' },
}
const STATUS_CLR_DARK = {
  not_started:     { bg:'#1f2937', color:'#9ca3af' },
  service_desk:    { bg:'#1e3a5f', color:'#93c5fd' },
  sd_waiting_info: { bg:'#1e1b4b', color:'#a5b4fc' },
  quality_meeting: { bg:'#3b2a00', color:'#fcd34d' },
  completed:       { bg:'#14532d', color:'#86efac' },
  cancelled:       { bg:'#4a1b0c', color:'#fca5a5' },
}
const ROOT_CAUSES = ['Fabrication','Matériau','Conception/design','Assemblage','Transport/manutention','Fournisseur','Installation','Commande/spécification','Autre']
const URGENCIES   = ['overnight','urgent','normal']
const URGENCY_LBL = { overnight:'Overnight', urgent:'Urgent', normal:'Normal' }
// Repli si le référentiel des marques est vide — même liste que TicketModal.
const BRANDS      = ['HIEX','HOME 2','INDEP','ResHall','SBG','STWD','Other']
const COLORS  = ['#E24B4A','#185FA5','#1D9E75','#BA7517','#888780','#ffffff']
const TOOLS   = [
  { id:'select',  icon:'ti-cursor-text',    key:'ticket.annot_select' },
  { id:'pen',     icon:'ti-pencil',         key:'ticket.annot_pen' },
  { id:'arrow',   icon:'ti-arrow-up-right', key:'ticket.annot_arrow' },
  { id:'rect',    icon:'ti-square',         key:'ticket.annot_rect' },
  { id:'circle',  icon:'ti-circle',         key:'ticket.annot_circle' },
  { id:'text',    icon:'ti-letter-t',       key:'ticket.annot_text' },
  { id:'measure', icon:'ti-ruler',          key:'ticket.annot_measure' },
]

// Status pipeline para avançar/recuar
const STATUS_FLOW = ['not_started','service_desk','sd_waiting_info','quality_meeting','completed']
function nextStatus(s) {
  const i = STATUS_FLOW.indexOf(s)
  return i < STATUS_FLOW.length - 1 ? STATUS_FLOW[i + 1] : null
}
function prevStatus(s) {
  if (s === 'cancelled') return null
  if (s === 'completed') return 'quality_meeting'
  // « Info en attente » est un état optionnel de l'étape Service Desk : depuis la
  // Réunion qualité on revient donc au Service Desk, et non à cet état d'attente.
  if (s === 'quality_meeting') return 'service_desk'
  const i = STATUS_FLOW.indexOf(s)
  return i > 0 ? STATUS_FLOW[i - 1] : null
}

// Message d'erreur : on annexe le détail renvoyé par Postgres/PostgREST.
// Un « Une erreur est survenue » nu ne dit pas si c'est un droit manquant, une
// contrainte violée ou une coupure réseau — impossible à diagnostiquer depuis
// une capture d'écran.
// Montant affiché : le signe précède le « $ » (−$49, et non $-49). Un coût net
// est négatif quand le crédit fournisseur dépasse les coûts de la ligne.
function money(v) {
  const n = Math.round(Number(v) || 0)
  return `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString()}`
}

function errMsg(t, e) {
  const detail = (e?.message || '').trim()
  return detail ? `${t('common.error')} — ${detail.slice(0, 160)}` : t('common.error')
}

function SectionHeader({ icon, title, right }) {
  return (
    <div className="flex items-center justify-between px-4 py-2.5 border-b border-gray-100 dark:border-gray-800">
      <div className="flex items-center gap-2 text-xs font-medium text-gray-900 dark:text-gray-100">
        <i className={`ti ${icon} text-blue-500 text-sm`} aria-hidden="true" />
        {title}
      </div>
      {right}
    </div>
  )
}

// ── Champ d'une ligne (libellé / valeur, fond zébré) ───────────────────────
function LineField({ label, value, highlight }) {
  return (
    <div className="flex justify-between py-1.5 px-2 odd:bg-white dark:odd:bg-gray-900 even:bg-gray-100 dark:even:bg-gray-800 border-b border-gray-200 dark:border-gray-600">
      <span className="text-gray-400">{label}</span>
      <span className={`text-gray-900 dark:text-gray-100 ${highlight ? 'text-red-500 font-medium' : ''}`}>{value}</span>
    </div>
  )
}

// ── Lightbox (visualisation agrandie avec zoom) ────────────────────────────
function Lightbox({ url, onClose }) {
  const { t } = useTranslation()
  const [scale, setScale] = useState(1)
  const [pos,   setPos]   = useState({ x: 0, y: 0 })
  const drag = useRef(null)

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const zoomBy = (d) => setScale(s => {
    const ns = Math.min(6, Math.max(1, +(s + d).toFixed(2)))
    if (ns <= 1) setPos({ x: 0, y: 0 })
    return ns
  })
  const reset = () => { setScale(1); setPos({ x: 0, y: 0 }) }

  const onWheel = (e) => { e.preventDefault(); zoomBy(e.deltaY < 0 ? 0.3 : -0.3) }
  const onDown  = (e) => { if (scale > 1) drag.current = { x: e.clientX - pos.x, y: e.clientY - pos.y } }
  const onMove  = (e) => { if (drag.current) setPos({ x: e.clientX - drag.current.x, y: e.clientY - drag.current.y }) }
  const onUp    = () => { drag.current = null }

  const btn = "w-9 h-9 rounded-full flex items-center justify-center text-white text-base border-0 cursor-pointer"
  const btnStyle = { background: 'rgba(255,255,255,0.15)' }

  return (
    <div className="fixed inset-0 z-[2000] flex items-center justify-center select-none"
      style={{ background: 'rgba(0,0,0,0.92)' }}
      onClick={onClose} onWheel={onWheel} onMouseMove={onMove} onMouseUp={onUp} onMouseLeave={onUp}>
      <div className="absolute top-4 right-4 flex gap-2 z-10" onClick={e => e.stopPropagation()}>
        <button className={btn} style={btnStyle} onClick={() => zoomBy(-0.5)} title={t('ticket.zoom_out')}><i className="ti ti-minus" /></button>
        <button className={btn} style={btnStyle} onClick={() => zoomBy(0.5)}  title={t('ticket.zoom_in')}><i className="ti ti-plus" /></button>
        <button className={btn} style={btnStyle} onClick={reset}              title={t('ticket.zoom_reset')}><i className="ti ti-aspect-ratio" /></button>
        <button className={btn} style={btnStyle} onClick={onClose}            title={t('common.close')}>✕</button>
      </div>
      <img src={url} draggable={false} alt=""
        onClick={e => e.stopPropagation()}
        onDoubleClick={e => { e.stopPropagation(); scale > 1 ? reset() : setScale(2.5) }}
        onMouseDown={onDown}
        style={{
          maxWidth: '95vw', maxHeight: '95vh', objectFit: 'contain',
          transform: `translate(${pos.x}px, ${pos.y}px) scale(${scale})`,
          transition: drag.current ? 'none' : 'transform 0.12s ease-out',
          cursor: scale > 1 ? 'grab' : 'zoom-in',
        }}
      />
      <div className="absolute bottom-4 left-1/2 -translate-x-1/2 text-white/60 text-xs" onClick={e => e.stopPropagation()}>
        {Math.round(scale * 100)}% · molette ou double-clic pour zoomer
      </div>
    </div>
  )
}

// ── Photo Annotator ────────────────────────────────────────────────────────
function PhotoAnnotator({ photo, onSave, onClose }) {
  const { t } = useTranslation()
  const canvasRef  = useRef(null)
  const fabricRef  = useRef(null)
  const [tool,     setTool]     = useState('select')
  const [color,    setColor]    = useState('#E24B4A')
  const [thick,    setThick]    = useState(3)
  const [measuring, setMeasuring] = useState(false)
  const [measureVal, setMeasureVal] = useState('')
  const [measureGrp, setMeasureGrp] = useState(null)
  const [fabricReady, setFabricReady] = useState(!!window.fabric)

  useEffect(() => {
    if (window.fabric) { setFabricReady(true); return }
    const s = document.createElement('script')
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/fabric.js/5.3.1/fabric.min.js'
    s.onload = () => setFabricReady(true)
    s.onerror = () => {
      const s2 = document.createElement('script')
      s2.src = 'https://cdn.jsdelivr.net/npm/fabric@5.3.1/dist/fabric.min.js'
      s2.onload = () => setFabricReady(true)
      document.head.appendChild(s2)
    }
    document.head.appendChild(s)
  }, [])

  useEffect(() => {
    if (!fabricReady || !canvasRef.current) return
    const canvas = new window.fabric.Canvas(canvasRef.current, { width: 560, height: 340 })
    fabricRef.current = canvas
    const src = photo.url || photo.preview
    const addImageToCanvas = (dataUrl) => {
      const imgEl = new Image()
      imgEl.onload = () => {
        const fabricImg = new window.fabric.Image(imgEl)
        const scale = Math.min(560 / imgEl.width, 380 / imgEl.height, 1)
        fabricImg.scale(scale)
        canvas.setWidth(Math.round(imgEl.width * scale))
        canvas.setHeight(Math.round(imgEl.height * scale))
        canvas.add(fabricImg)
        fabricImg.selectable = false
        fabricImg.evented = false
        canvas.sendToBack(fabricImg)
        canvas.renderAll()
      }
      imgEl.src = dataUrl
    }
    fetch(src)
      .then(r => r.blob())
      .then(blob => {
        const reader = new FileReader()
        reader.onload = e => addImageToCanvas(e.target.result)
        reader.readAsDataURL(blob)
      })
      .catch(() => addImageToCanvas(src))
    return () => canvas.dispose()
  }, [fabricReady])

  useEffect(() => {
    const canvas = fabricRef.current
    if (!canvas) return
    canvas.isDrawingMode = false
    canvas.off('mouse:down'); canvas.off('mouse:move'); canvas.off('mouse:up')
    if (tool === 'pen') {
      canvas.isDrawingMode = true
      canvas.freeDrawingBrush.color = color
      canvas.freeDrawingBrush.width = thick
      return
    }
    canvas.selection = tool === 'select'
    if (tool === 'measure') {
      let pts = []; let tempLine = null
      canvas.on('mouse:down', o => {
        const p = canvas.getPointer(o.e)
        if (pts.length === 0) { pts = [p] }
        else {
          pts.push(p)
          if (tempLine) canvas.remove(tempLine)
          const line = new window.fabric.Line([pts[0].x,pts[0].y,pts[1].x,pts[1].y],{stroke:color,strokeWidth:2,selectable:false,evented:false})
          const d1 = new window.fabric.Circle({left:pts[0].x-4,top:pts[0].y-4,radius:4,fill:color,selectable:false,evented:false})
          const d2 = new window.fabric.Circle({left:pts[1].x-4,top:pts[1].y-4,radius:4,fill:color,selectable:false,evented:false})
          const grp = new window.fabric.Group([line,d1,d2],{selectable:true})
          canvas.add(grp); setMeasureGrp(grp); canvas.renderAll()
          pts = []; setMeasuring(true)
        }
      })
      canvas.on('mouse:move', o => {
        if (pts.length === 1) {
          if (tempLine) canvas.remove(tempLine)
          const p = canvas.getPointer(o.e)
          tempLine = new window.fabric.Line([pts[0].x,pts[0].y,p.x,p.y],{stroke:color,strokeWidth:2,selectable:false,strokeDashArray:[4,4]})
          canvas.add(tempLine); canvas.renderAll()
        }
      })
      return
    }
    if (['arrow','rect','circle','text'].includes(tool)) {
      let origin = null; let shape = null
      canvas.on('mouse:down', o => {
        origin = canvas.getPointer(o.e)
        if (tool === 'text') {
          const txt = new window.fabric.IText('Text',{left:origin.x,top:origin.y,fontSize:16,fill:color,fontFamily:'sans-serif',editable:true})
          canvas.add(txt); canvas.setActiveObject(txt); txt.enterEditing(); canvas.renderAll(); origin = null
        }
      })
      canvas.on('mouse:move', o => {
        if (!origin) return
        const p = canvas.getPointer(o.e)
        if (shape) canvas.remove(shape)
        if (tool === 'rect') shape = new window.fabric.Rect({left:Math.min(origin.x,p.x),top:Math.min(origin.y,p.y),width:Math.abs(p.x-origin.x),height:Math.abs(p.y-origin.y),stroke:color,strokeWidth:thick,fill:'transparent'})
        else if (tool === 'circle') { const r=Math.sqrt(Math.pow(p.x-origin.x,2)+Math.pow(p.y-origin.y,2))/2; shape=new window.fabric.Circle({left:Math.min(origin.x,p.x),top:Math.min(origin.y,p.y),radius:r,stroke:color,strokeWidth:thick,fill:'transparent'}) }
        else if (tool === 'arrow') { const angle=Math.atan2(p.y-origin.y,p.x-origin.x)*180/Math.PI; const len=Math.sqrt(Math.pow(p.x-origin.x,2)+Math.pow(p.y-origin.y,2)); shape=new window.fabric.Group([new window.fabric.Line([0,0,len,0],{stroke:color,strokeWidth:thick}),new window.fabric.Triangle({width:12,height:14,fill:color,left:len-6,top:-7})],{left:origin.x,top:origin.y,angle,originX:'left',originY:'center'}) }
        if (shape) { canvas.add(shape); canvas.renderAll() }
      })
      canvas.on('mouse:up', () => { shape=null; origin=null })
    }
  }, [tool, color, thick, fabricReady])

  const handleSaveMeasure = () => {
    if (!measureVal || !measureGrp || !fabricRef.current) return
    const b = measureGrp.getBoundingRect()
    const bg = new window.fabric.Rect({left:b.left+b.width/2-30,top:b.top-22,width:60,height:20,fill:color,rx:4,ry:4,selectable:false})
    const tx = new window.fabric.Text(`${measureVal} cm`,{left:b.left+b.width/2,top:b.top-20,fontSize:11,fill:'white',fontFamily:'sans-serif',originX:'center',selectable:false})
    fabricRef.current.add(bg,tx); fabricRef.current.renderAll()
    setMeasuring(false); setMeasureVal(''); setMeasureGrp(null); setTool('select')
  }

  const handleUndo = () => {
    const c = fabricRef.current; if (!c) return
    const objs = c.getObjects(); if (objs.length > 1) { c.remove(objs[objs.length-1]); c.renderAll() }
  }

  const handleDeleteSelected = () => {
    const c = fabricRef.current; if (!c) return
    const active = c.getActiveObject()
    if (active?.isEditing) return // texte en cours d'édition
    const objs = c.getActiveObjects()
    if (!objs.length) return
    objs.forEach(o => c.remove(o))
    c.discardActiveObject()
    c.renderAll()
  }

  // Touche Delete/Backspace pour supprimer l'annotation sélectionnée
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return
      const c = fabricRef.current; if (!c) return
      const active = c.getActiveObject()
      if (!active || active.isEditing) return
      e.preventDefault()
      handleDeleteSelected()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  const handleSave = () => {
    const c = fabricRef.current; if (!c) return
    onSave(c.toDataURL({ format:'jpeg', quality:0.85 }))
  }

  return (
    <div className="fixed inset-0 bg-black/80 z-[200] flex items-center justify-center p-4">
      <div className="bg-white dark:bg-[#161B22] rounded-xl border border-gray-200 dark:border-gray-700 overflow-hidden" style={{ maxWidth:620 }}>
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-gray-200 dark:border-gray-700">
          <span className="text-sm font-medium text-gray-900 dark:text-gray-100">{t('ticket.annotation')}</span>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 bg-transparent border-0 cursor-pointer text-lg">✕</button>
        </div>
        <div className="px-3 py-2 border-b border-gray-100 dark:border-gray-800 flex items-center gap-1 flex-wrap bg-gray-50 dark:bg-[#0D1117]">
          {TOOLS.map(tk => (
            <button key={tk.id} onClick={() => setTool(tk.id)} title={t(tk.key)} aria-label={t(tk.key)}
              className="w-7 h-7 rounded flex items-center justify-center border cursor-pointer transition-all"
              style={{ border: tool===tk.id ? `1.5px solid ${color}` : '0.5px solid var(--color-border-tertiary)', background: tool===tk.id ? color+'22' : 'var(--color-background-primary)', color: tool===tk.id ? color : 'var(--color-text-secondary)' }}>
              <i className={`ti ${tk.icon}`} style={{ fontSize:13 }} aria-hidden="true" />
            </button>
          ))}
          <div style={{ width:1,height:20,background:'var(--color-border-tertiary)',margin:'0 3px' }} />
          {COLORS.map(c => (
            <div key={c} onClick={() => setColor(c)} style={{ width:14,height:14,borderRadius:'50%',background:c,cursor:'pointer',border:color===c?'2px solid #185FA5':'1px solid var(--color-border-tertiary)',flexShrink:0 }} />
          ))}
          <div style={{ width:1,height:20,background:'var(--color-border-tertiary)',margin:'0 3px' }} />
          <input type="range" min="1" max="8" value={thick} onChange={e => setThick(Number(e.target.value))} style={{ width:60 }} />
          <div style={{ width:1,height:20,background:'var(--color-border-tertiary)',margin:'0 3px' }} />
          <button onClick={handleUndo} title={t('ticket.annot_undo')} aria-label={t('ticket.annot_undo')} className="w-7 h-7 rounded flex items-center justify-center border border-gray-200 dark:border-gray-700 cursor-pointer bg-transparent">
            <i className="ti ti-arrow-back-up" style={{ fontSize:13,color:'var(--color-text-secondary)' }} aria-hidden="true" />
          </button>
          <button onClick={handleDeleteSelected} title={t('ticket.annot_delete')} aria-label={t('ticket.annot_delete')} className="w-7 h-7 rounded flex items-center justify-center border border-gray-200 dark:border-gray-700 cursor-pointer bg-transparent">
            <i className="ti ti-trash" style={{ fontSize:13, color:'#ef4444' }} aria-hidden="true" />
          </button>
        </div>
        {measuring && (
          <div className="px-4 py-2 bg-amber-50 dark:bg-amber-900/20 border-b border-amber-200 dark:border-amber-800 flex items-center gap-3">
            <i className="ti ti-ruler text-amber-600 text-sm" aria-hidden="true" />
            <span className="text-xs text-amber-700 dark:text-amber-300">{t('ticket.annot_measure_prompt')}</span>
            <input type="text" value={measureVal} onChange={e => setMeasureVal(e.target.value)}
              className="border border-amber-300 rounded px-2 py-1 text-xs w-20 outline-none dark:bg-[#161B22] dark:text-gray-100"
              placeholder="ex: 35" autoFocus onKeyDown={e => e.key==='Enter' && handleSaveMeasure()} />
            <span className="text-xs text-amber-600">cm</span>
            <button onClick={handleSaveMeasure} className="btn-primary text-xs py-1 px-3">OK</button>
          </div>
        )}
        <div style={{ overflow:'auto', maxHeight:400 }}>
          <canvas ref={canvasRef} />
        </div>
        <div className="flex justify-end gap-2 px-4 py-3 border-t border-gray-100 dark:border-gray-800">
          <button onClick={onClose} className="btn-ghost text-xs">{t('common.cancel')}</button>
          <button onClick={handleSave} className="btn-primary text-xs">{t('common.save')}</button>
        </div>
      </div>
    </div>
  )
}

// ── Line Card (display + edit) ─────────────────────────────────────────────
function LineCard({ line, occurrenceId, onUpdate, onDelete, plants, status, t, canEdit: canEditProp, onView, highlighted }) {
  const queryClient = useQueryClient()
  const categoryOptions   = useCategories()
  const departmentOptions = useDepartments()
  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState({ ...line })
  const [annotating, setAnnotating] = useState(null)
  const [isDragging, setIsDragging] = useState(false)
  const fileRef = useRef(null)

  // Coût + classification au niveau de la ligne (édités inline, hors du mode édition descriptif)
  const costFields = (l) => ({
    cost_furniture:  l.cost_furniture  != null ? String(l.cost_furniture)  : '',
    cost_freight:    l.cost_freight    != null ? String(l.cost_freight)    : '',
    cost_install:    l.cost_install    != null ? String(l.cost_install)    : '',
    supplier_credit: l.supplier_credit != null ? String(l.supplier_credit) : '',
  })
  const [clf, setClf] = useState({
    ...costFields(line),
    categories:        line.categories || '',
    department:        line.department || '',
    root_cause:        line.root_cause || '',
    corrective_action: line.corrective_action || '',
  })
  const [clfDirty, setClfDirty] = useState(false)

  // Coût de la ligne : les trois postes moins le crédit obtenu du fournisseur.
  // Un crédit supérieur aux coûts donne un net négatif — c'est voulu, la ligne
  // a rapporté plus qu'elle n'a coûté et le total de l'occurrence doit le refléter.
  const clfCostGross = ['cost_furniture','cost_freight','cost_install'].reduce((s, k) => s + (Number(clf[k]) || 0), 0)
  const clfCredit    = Number(clf.supplier_credit) || 0
  const clfCostNet   = clfCostGross - clfCredit

  // Re-synchronise depuis la ligne quand les valeurs persistées changent
  // (après sauvegarde / refetch). N'écrase pas une saisie en cours car le prop
  // `line` ne change qu'après un save réussi.
  useEffect(() => {
    setClf({
      ...costFields(line),
      categories:        line.categories || '',
      department:        line.department || '',
      root_cause:        line.root_cause || '',
      corrective_action: line.corrective_action || '',
    })
    setClfDirty(false)
  }, [line.id, line.cost_furniture, line.cost_freight, line.cost_install, line.supplier_credit, line.categories, line.department, line.root_cause, line.corrective_action])

  const { data: photos, refetch: refetchPhotos } = useQuery({
    queryKey: ['line-photos', line.id],
    queryFn: async () => {
      const { data } = await supabase.from('ticket_photos').select('*').eq('line_id', line.id).order('created_at')
      return data || []
    },
    enabled: !!line.id,
  })

  const uploadMut = useMutation({
    mutationFn: async (rawFile) => {
      const file  = await normalizeMediaFile(rawFile)
      const video = isVideoFile(file)
      const ext   = (file.name || 'photo.jpg').split('.').pop().replace(/[^a-z0-9]/gi, '') || 'jpg'
      const path  = `tickets/${occurrenceId}/${Date.now()}_line${line.id}.${ext}`
      const { error: upErr } = await supabase.storage.from('ticket-photos').upload(path, file, { contentType: file.type || undefined })
      if (upErr) throw upErr
      const { data: urlData } = supabase.storage.from('ticket-photos').getPublicUrl(path)
      const { error: dbErr } = await supabase.from('ticket_photos').insert({
        ticket_id: occurrenceId, url: urlData.publicUrl, name: file.name, path, line_id: line.id, media_type: video ? 'video' : 'image'
      })
      if (dbErr) throw dbErr
    },
    onSuccess: () => { refetchPhotos(); toast.success(t('common.save')) },
    onError: (e) => { console.error('Upload error:', e); toast.error(e?.message || t('common.error')) },
  })

  const deletePhotoMut = useMutation({
    mutationFn: async ({ photoId, path }) => {
      if (path) await supabase.storage.from('ticket-photos').remove([path])
      await supabase.from('ticket_photos').delete().eq('id', photoId)
    },
    onSuccess: () => refetchPhotos(),
  })

  const saveAnnotationMut = useMutation({
    mutationFn: async ({ photoId, path, dataUrl }) => {
      // Convert dataUrl to blob
      const arr  = dataUrl.split(',')
      const mime = arr[0].match(/:(.*?);/)[1]
      const bstr = atob(arr[1])
      let n = bstr.length
      const u8arr = new Uint8Array(n)
      while (n--) u8arr[n] = bstr.charCodeAt(n)
      const blob = new Blob([u8arr], { type: mime })

      // Usar sempre o mesmo path base (remove _annotated se já existir)
      const basePath = path.replace(/_annotated(\.jpg)?$/, '').replace(/\.[^.]+$/, '')
      const newPath  = basePath + '_annotated.jpg'

      const { error: upErr } = await supabase.storage
        .from('ticket-photos')
        .upload(newPath, blob, { upsert: true, contentType: 'image/jpeg' })
      if (upErr) throw upErr

      const { data: urlData } = supabase.storage.from('ticket-photos').getPublicUrl(newPath)
      const { error: dbErr } = await supabase
        .from('ticket_photos')
        .update({ url: urlData.publicUrl, path: newPath })
        .eq('id', photoId)
      if (dbErr) throw dbErr
    },
    onSuccess: () => { refetchPhotos(); setAnnotating(null); toast.success(t('common.save')) },
    onError: (e) => { console.error('Annotation save error:', e); toast.error(e?.message || t('common.error')) },
  })

  // Upload d'une liste de fichiers (input ou glisser-déposer)
  const handleFiles = (fileList) => {
    Array.from(fileList || []).forEach(f => {
      if (isVideoFile(f) && f.size > MAX_VIDEO_BYTES) {
        toast.error(`${f.name} — ${t('ticket.video_too_large', { mb: MAX_VIDEO_MB })}`)
        return
      }
      uploadMut.mutate(f)
    })
  }

  // Glisser-déposer : fichiers locaux (y compris dossiers SharePoint synchronisés
  // via OneDrive) ou, à défaut, un lien glissé (tentative best-effort).
  const handleDrop = async (e) => {
    e.preventDefault()
    setIsDragging(false)
    if (!canEditLine) return
    const files = e.dataTransfer?.files
    if (files && files.length) { handleFiles(files); return }
    const uri = (e.dataTransfer?.getData('text/uri-list') || e.dataTransfer?.getData('text/plain') || '').trim()
    if (!/^https?:\/\//i.test(uri)) return
    const url = uri.split('\n').find(l => /^https?:\/\//i.test(l)) || uri
    try {
      const res  = await fetch(url)
      const blob = await res.blob()
      if (!/^(image|video)\//.test(blob.type)) throw new Error('not-media')
      const name = decodeURIComponent((url.split('/').pop() || 'photo.jpg').split('?')[0])
      handleFiles([new File([blob], name || 'photo.jpg', { type: blob.type })])
    } catch {
      toast.error(t('ticket.sharepoint_drop_hint'))
    }
  }

  const saveLine = async () => {
    const payload = {
      quality_issue: form.quality_issue,
      description:   form.description || null,
      line_item:     form.line_item,
      foliot_id:     form.foliot_id,
      ref_so:        form.ref_so || null,
      plant:         form.plant,
      affected_qty:  form.affected_qty ? Number(form.affected_qty) : null,
      total_qty:     form.total_qty    ? Number(form.total_qty)    : null,
      completion_type: form.completion_type || null,
    }
    try {
      await linesApi.update(occurrenceId, line, payload, form.quality_issue || line.quality_issue)
      // Le titre suit l'intitulé de la 1re ligne. Sur le chemin de la couche
      // API c'est déjà fait, dans la même transaction que l'écriture : l'appel
      // ne part pas.
      await linesApi.syncTitle(occurrenceId)
    } catch (e) { toast.error(errMsg(t, e)); return }
    queryClient.invalidateQueries({ queryKey: ['ticket-history', occurrenceId] })
    toast.success(t('common.save'))
    onUpdate()
    setEditing(false)
  }

  const saveClassification = async () => {
    // Le crédit fournisseur compte comme un poste saisi : une ligne qui n'a
    // qu'un crédit a bien un coût net (négatif), pas un coût inconnu.
    const parts = [clf.cost_furniture, clf.cost_freight, clf.cost_install, clf.supplier_credit]
    const anyCost = parts.some(v => v !== '' && v != null)
    const payload = {
      cost_furniture:    clf.cost_furniture === '' ? null : Number(clf.cost_furniture),
      cost_freight:      clf.cost_freight === '' ? null : Number(clf.cost_freight),
      cost_install:      clf.cost_install === '' ? null : Number(clf.cost_install),
      supplier_credit:   clf.supplier_credit === '' ? null : Number(clf.supplier_credit),
      cost_approx:       anyCost ? clfCostNet : null,   // 3 postes − crédit fournisseur
      categories:        clf.categories || null,
      department:        clf.department || null,
      root_cause:        clf.root_cause || null,
      corrective_action: clf.corrective_action || null,
    }
    // `cost_approx` reste dans le payload : le chemin Supabase l'écrit, la
    // couche API le refuse et le recalcule elle-même. L'adaptateur retire ce
    // qu'il faut — le formulaire, lui, n'a pas à savoir lequel des deux parle.
    try {
      await linesApi.update(occurrenceId, line, payload, line.quality_issue)
    } catch (e) { toast.error(errMsg(t, e)); return }
    queryClient.invalidateQueries({ queryKey: ['ticket-history', occurrenceId] })
    toast.success(t('common.save'))
    onUpdate()
    setClfDirty(false)
  }

  // canEdit: role-based (from parent) AND status allows it
  const canEditLine = canEditProp && ['service_desk','sd_waiting_info','quality_meeting','not_started'].includes(status)

  // Coût visible dès le Service Desk ; classification réservée à la Réunion qualité.
  // Édition gérée par le rôle (canEditProp), comme les sections au niveau occurrence.
  const showLineCost  = ['service_desk','sd_waiting_info','quality_meeting','completed'].includes(status)
  const showLineClass = ['quality_meeting','completed'].includes(status)

  // Le tri se fait sur `mime_type` d'abord, pas sur l'extension de l'URL :
  // une photo servie par l'API n'en a pas. Voir `isImageMedia`.
  const videoPhotos = (photos || []).filter(p =>  isVideoMedia(p))
  const imgPhotos   = (photos || []).filter(p =>  isImageMedia(p))
  const filePhotos  = (photos || []).filter(p => !isVideoMedia(p) && !isImageMedia(p))

  const completionLabel = line.completion_type === 'complete' ? t('ticket.complete_product')
    : line.completion_type === 'parts' ? t('ticket.parts_only') : null

  const idFields = [
    [t('ticket.line_item'),      line.line_item],
    [t('ticket.foliot_id'),      line.foliot_id],
    [t('ticket.ref_so'),         line.ref_so],
    [t('ticket.plant'),          line.plant],
    [t('ticket.completion_type'), completionLabel],
  ].filter(([, v]) => v)

  return (
    <div id={`line-${line.id}`}
      className={`border rounded-lg mb-3 overflow-hidden transition-shadow duration-500 ${highlighted
        ? 'border-blue-400 dark:border-blue-500 ring-2 ring-blue-400/60'
        : 'border-gray-200 dark:border-gray-700'}`}>
      <div className="flex items-center justify-between px-3 py-2 bg-gray-50 dark:bg-[#161B22] border-b border-gray-100 dark:border-gray-800">
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-gray-900 dark:text-gray-100">{t('ticket.line_n')} {line.sort_order + 1}</span>
        </div>
        {canEditLine && (
          <div className="flex gap-1">
            <button onClick={() => setEditing(!editing)} className="btn-ghost text-xs py-0.5 px-2">
              <i className={`ti ${editing ? 'ti-x' : 'ti-edit'} text-xs`} aria-hidden="true" />
            </button>
            <button onClick={() => { if (window.confirm(t('ticket.delete_line'))) onDelete(line.id) }}
              className="text-xs py-0.5 px-2 rounded border border-red-200 dark:border-red-900 text-red-500 bg-transparent cursor-pointer">
              <i className="ti ti-trash text-xs" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      <div className="px-3 py-3">
        {editing ? (
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <div className="col-span-2">
                <label className="label">{t('ticket.issue')} *</label>
                <input className="input text-xs" value={form.quality_issue || ''} onChange={e => setForm(f => ({...f, quality_issue: e.target.value}))} />
              </div>
              <div className="col-span-2">
                <label className="label">{t('ticket.description')}</label>
                <textarea className="input text-xs" rows={2} value={form.description || ''} onChange={e => setForm(f => ({...f, description: e.target.value}))} />
              </div>
              <div>
                <label className="label">{t('ticket.line_item')}</label>
                <input className="input text-xs" value={form.line_item || ''} onChange={e => setForm(f => ({...f, line_item: e.target.value}))} />
              </div>
              <div>
                <label className="label">{t('ticket.foliot_id')}</label>
                <input className="input text-xs" value={form.foliot_id || ''} onChange={e => setForm(f => ({...f, foliot_id: e.target.value}))} />
              </div>
              <div>
                <label className="label">{t('ticket.ref_so')}</label>
                <input className="input text-xs" value={form.ref_so || ''} onChange={e => setForm(f => ({...f, ref_so: e.target.value}))} placeholder="REF SO..." />
              </div>
              <div>
                <label className="label">{t('ticket.plant')}</label>
                <select className="input text-xs" value={form.plant || ''} onChange={e => setForm(f => ({...f, plant: e.target.value}))}>
                  <option value="">—</option>
                  {(plants || []).map(p => <option key={p.id} value={p.name}>{p.name}</option>)}
                </select>
              </div>
              <div>
                <label className="label">{t('ticket.affected_qty')}</label>
                <input className="input text-xs" type="number" value={form.affected_qty || ''} onChange={e => setForm(f => ({...f, affected_qty: e.target.value}))} />
              </div>
              <div>
                <label className="label">{t('ticket.total_qty')}</label>
                <input className="input text-xs" type="number" value={form.total_qty || ''} onChange={e => setForm(f => ({...f, total_qty: e.target.value}))} />
              </div>
              <div className="col-span-2">
                <label className="label">{t('ticket.completion_type')}</label>
                <select className="input text-xs" value={form.completion_type || ''} onChange={e => setForm(f => ({...f, completion_type: e.target.value}))}>
                  <option value="">—</option>
                  <option value="complete">{t('ticket.complete_product')}</option>
                  <option value="parts">{t('ticket.parts_only')}</option>
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button onClick={() => setEditing(false)} className="btn-ghost text-xs">{t('common.cancel')}</button>
              <button onClick={saveLine} className="btn-primary text-xs">{t('common.save')}</button>
            </div>
          </div>
        ) : (
          <div className="text-xs mb-2">
            {line.quality_issue && (
              <div className="text-gray-900 dark:text-gray-100 font-medium mb-1">{line.quality_issue}</div>
            )}
            {line.description && (
              <div className="text-gray-600 dark:text-gray-300 mb-2">{line.description}</div>
            )}
            {idFields.length > 0 && (
              <div className="grid grid-cols-2 gap-x-4 gap-y-1">
                {idFields.map(([label, val]) => <LineField key={label} label={label} value={val} />)}
              </div>
            )}
            {/* Affected qty et Total qty toujours côte à côte */}
            <div className="grid grid-cols-2 gap-x-4 gap-y-1 mt-1">
              <LineField label={t('ticket.affected_qty')} value={line.affected_qty != null ? line.affected_qty : '—'} />
              <LineField label={t('ticket.total_qty')}    value={line.total_qty    != null ? line.total_qty    : '—'} />
            </div>
          </div>
        )}

        {/* Photos */}
        <div
          className={`border-t border-gray-100 dark:border-gray-800 pt-2 mt-2 rounded-b-lg transition-colors ${isDragging && canEditLine ? 'ring-2 ring-inset ring-blue-400 bg-blue-50/50 dark:bg-blue-900/20' : ''}`}
          onDragOver={canEditLine ? (e) => { e.preventDefault(); setIsDragging(true) } : undefined}
          onDragEnter={canEditLine ? (e) => { e.preventDefault(); setIsDragging(true) } : undefined}
          onDragLeave={canEditLine ? (e) => { e.preventDefault(); if (e.currentTarget === e.target) setIsDragging(false) } : undefined}
          onDrop={canEditLine ? handleDrop : undefined}
        >
          {imgPhotos.length > 0 && (
            <div className="flex flex-wrap gap-2 mb-2">
              {imgPhotos.map(p => (
                <div key={p.id} className="relative group">
                  <img src={p.url} alt="" onClick={() => onView(p.url)}
                    className="w-24 h-24 object-cover rounded border border-gray-200 dark:border-gray-700 cursor-zoom-in" />
                  <div className="absolute top-1 right-1 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                    {canEditLine && (
                      <button onClick={e => { e.stopPropagation(); setAnnotating(p) }} title="Annoter"
                        className="w-5 h-5 rounded bg-black/60 hover:bg-black/80 text-white flex items-center justify-center border-0 cursor-pointer">
                        <i className="ti ti-pencil" style={{ fontSize:10 }} aria-hidden="true" />
                      </button>
                    )}
                    {canEditLine && (
                      <button onClick={e => { e.stopPropagation(); deletePhotoMut.mutate({ photoId: p.id, path: p.path }) }} title={t('common.delete')}
                        className="w-5 h-5 rounded bg-red-500 hover:bg-red-600 text-white flex items-center justify-center border-0 cursor-pointer">
                        <i className="ti ti-x" style={{ fontSize:10 }} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                  <div className="absolute bottom-1 right-1 opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none">
                    <i className="ti ti-zoom-in text-white" style={{ fontSize:13, filter:'drop-shadow(0 1px 2px rgba(0,0,0,0.9))' }} aria-hidden="true" />
                  </div>
                </div>
              ))}
            </div>
          )}
          {videoPhotos.length > 0 && (
            <div className="flex flex-wrap gap-2 mb-2">
              {videoPhotos.map(p => (
                <div key={p.id} className="relative group">
                  <video src={p.url} controls playsInline className="w-44 rounded border border-gray-200 dark:border-gray-700 bg-black" />
                  {canEditLine && (
                    <button onClick={() => deletePhotoMut.mutate({ photoId: p.id, path: p.path })} title={t('common.delete')}
                      className="absolute top-1 right-1 w-5 h-5 rounded bg-red-500 hover:bg-red-600 text-white flex items-center justify-center border-0 cursor-pointer opacity-0 group-hover:opacity-100 transition-opacity">
                      <i className="ti ti-x" style={{ fontSize:10 }} aria-hidden="true" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
          {filePhotos.map(p => (
            <div key={p.id} className="flex items-center gap-2 px-2 py-1.5 bg-gray-50 dark:bg-[#161B22] rounded text-xs mb-1">
              <i className="ti ti-file text-red-400 text-sm" aria-hidden="true" />
              <a href={p.url} target="_blank" rel="noreferrer" className="flex-1 text-blue-500 hover:underline">{p.name}</a>
              {canEditLine && (
                <button onClick={() => deletePhotoMut.mutate({ photoId: p.id, path: p.path })} className="text-red-400 bg-transparent border-0 cursor-pointer p-0">
                  <i className="ti ti-trash text-xs" aria-hidden="true" />
                </button>
              )}
            </div>
          ))}

          {canEditLine && (
            <div className="flex items-center gap-2 flex-wrap">
              <label className="btn-ghost text-xs py-1 px-2 cursor-pointer">
                <i className="ti ti-upload text-xs" aria-hidden="true" /> {(photos || []).length === 0 ? t('ticket.add_media') : t('common.add')}
                <input ref={fileRef} type="file" accept="image/*,.heic,.heif,video/*,.pdf" multiple className="hidden"
                  onChange={e => { handleFiles(e.target.files); e.target.value = '' }} />
              </label>
              <span className="text-[11px] text-gray-400 flex items-center gap-1">
                <i className="ti ti-drag-drop text-xs" aria-hidden="true" /> {t('ticket.or_drag_drop')}
              </span>
            </div>
          )}
        </div>

        {/* Coût (Service Desk) + classification (Réunion qualité) — par ligne */}
        {(showLineCost || showLineClass) && (
          <div className="border-t border-gray-100 dark:border-gray-800 pt-3 mt-3 flex flex-col gap-3">
            {showLineCost && (
              <div>
                <div className="text-[11px] font-medium text-gray-400 mb-1 flex items-center gap-1">
                  <i className="ti ti-notes text-blue-500" aria-hidden="true" /> {t('ticket.step2')}
                </div>
                <div className="flex flex-col gap-2">
                  {[
                    ['cost_furniture',  t('ticket.cost_furniture')],
                    ['cost_freight',    t('ticket.cost_freight')],
                    ['cost_install',    t('ticket.cost_install')],
                    ['supplier_credit', t('ticket.supplier_credit')],
                  ].map(([key, label]) => (
                    <div key={key}>
                      {/* Le crédit se soustrait : signalé par le libellé et le « −$ »
                          du gabarit, pour qu'on ne le saisisse pas en négatif. */}
                      <label className="label">{label}</label>
                      <input type="number" min="0" value={clf[key]}
                        onChange={e => { setClf(c => ({ ...c, [key]: e.target.value })); setClfDirty(true) }}
                        disabled={!canEditProp} placeholder={key === 'supplier_credit' ? '−$0.00' : '$0.00'}
                        className="input text-xs disabled:opacity-60 disabled:cursor-not-allowed" />
                    </div>
                  ))}
                  <div className="flex justify-between items-center pt-1 border-t border-gray-100 dark:border-gray-800 text-xs font-medium text-gray-700 dark:text-gray-300">
                    <span>{t('ticket.cost')}</span>
                    <span className="font-mono">{money(clfCostNet)}</span>
                  </div>
                  {/* Détail du calcul, seulement quand un crédit est saisi —
                      sinon le net diffère des postes sans explication. */}
                  {clfCredit !== 0 && (
                    <div className="flex justify-between items-center text-[11px] text-gray-400 -mt-1">
                      <span>{t('ticket.credit_applied')}</span>
                      <span className="font-mono">{`${money(clfCostGross)} − ${money(clfCredit)}`}</span>
                    </div>
                  )}
                </div>
              </div>
            )}
            {showLineClass && (
              <div>
                <div className="text-[11px] font-medium text-gray-400 mb-1 flex items-center gap-1">
                  <i className="ti ti-clipboard-check text-blue-500" aria-hidden="true" /> {t('ticket.step3')}
                </div>
                <div className="flex flex-col gap-2">
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="label">{t('ticket.categories')}</label>
                      <select value={clf.categories} disabled={!canEditProp}
                        onChange={e => { setClf(c => ({ ...c, categories: e.target.value })); setClfDirty(true) }}
                        className="input text-xs disabled:opacity-60 disabled:cursor-not-allowed">
                        <option value="">—</option>
                        {clf.categories && !categoryOptions.includes(clf.categories) && <option value={clf.categories}>{clf.categories}</option>}
                        {categoryOptions.map(c => <option key={c}>{c}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="label">{t('ticket.department')}</label>
                      <select value={clf.department} disabled={!canEditProp}
                        onChange={e => { setClf(c => ({ ...c, department: e.target.value })); setClfDirty(true) }}
                        className="input text-xs disabled:opacity-60 disabled:cursor-not-allowed">
                        <option value="">—</option>
                        {clf.department && !departmentOptions.includes(clf.department) && <option value={clf.department}>{clf.department}</option>}
                        {departmentOptions.map(d => <option key={d}>{d}</option>)}
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className="label">{t('ticket.root_cause')}</label>
                    <select value={clf.root_cause} disabled={!canEditProp}
                      onChange={e => { setClf(c => ({ ...c, root_cause: e.target.value })); setClfDirty(true) }}
                      className="input text-xs disabled:opacity-60 disabled:cursor-not-allowed">
                      <option value="">—</option>
                      {clf.root_cause && !ROOT_CAUSES.includes(clf.root_cause) && <option value={clf.root_cause}>{clf.root_cause}</option>}
                      {ROOT_CAUSES.map(r => <option key={r}>{r}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="label">{t('ticket.corrective_action')}</label>
                    <textarea rows={2} value={clf.corrective_action} disabled={!canEditProp}
                      onChange={e => { setClf(c => ({ ...c, corrective_action: e.target.value })); setClfDirty(true) }}
                      placeholder={t('ticket.corrective_placeholder')}
                      className="input resize-y text-xs disabled:opacity-60 disabled:cursor-not-allowed" />
                  </div>
                </div>
              </div>
            )}
            {canEditProp && clfDirty && (
              <div className="flex justify-end">
                <button onClick={saveClassification} className="btn-primary text-xs">{t('common.save')}</button>
              </div>
            )}
          </div>
        )}
      </div>

      {annotating && (
        <PhotoAnnotator
          photo={annotating}
          onSave={(dataUrl) => saveAnnotationMut.mutate({ photoId: annotating.id, path: annotating.path, dataUrl })}
          onClose={() => setAnnotating(null)}
        />
      )}
    </div>
  )
}

// ── Main Component ─────────────────────────────────────────────────────────
export default function TicketDetail() {
  const { id }      = useParams()
  const { t }       = useTranslation()
  const navigate    = useNavigate()
  const queryClient = useQueryClient()
  const { canEdit } = usePermissions()

  const [searchParams] = useState(() => new URLSearchParams(window.location.search))
  const fromMeeting    = searchParams.get('from') === 'meeting'
  const meetingId      = searchParams.get('meetingId')

  const [sdNotes,     setSdNotes]     = useState('')
  const [scNumber,    setScNumber]    = useState('')
  const [initialized, setInitialized] = useState(false)
  const [lightbox,    setLightbox]    = useState(null)
  const [addingLine,  setAddingLine]  = useState(false)
  const [newLine,     setNewLine]     = useState({ quality_issue:'', description:'', line_item:'', foliot_id:'', ref_so:'', plant:'', affected_qty:'', total_qty:'', completion_type:'' })

  // Edição dos campos de informação
  const [editingInfo, setEditingInfo] = useState(false)
  const [infoDraft,   setInfoDraft]   = useState(null)

  const { dark: isDark } = useThemeStore()
  const SC = isDark ? STATUS_CLR_DARK : STATUS_CLR_LIGHT

  const { data: ticket, isLoading } = useQuery({
    queryKey: ['ticket', id],
    queryFn: () => ticketApi.get(id).then(r => r.data),
  })

  useEffect(() => {
    if (ticket && !initialized) {
      setSdNotes(ticket.service_desk_notes || '')
      setScNumber(ticket.sc_number || '')
      setInitialized(true)
    }
  }, [ticket, initialized])

  const { data: lines, refetch: refetchLines } = useQuery({
    queryKey: ['occurrence-lines', id],
    // Erreur levée (et non liste vide) : React Query réessaie, et une panne ne
    // se fait plus passer pour une occurrence sans ligne. Les deux chemins
    // lèvent.
    queryFn: () => linesApi.list(id),
    enabled: !!id,
  })

  // Coût de l'occurrence = somme des coûts des lignes (source de vérité).
  // Repli sur le coût au niveau occurrence pour les enregistrements sans lignes
  // (import / héritage), exactement comme la liste (getCost).
  // Une ligne chiffrée fait référence, même si le net est nul ou négatif
  // (crédit fournisseur ≥ coûts) — un test « > 0 » retomberait à tort sur
  // l'en-tête et masquerait le crédit.
  const lineCostSum   = (lines || []).reduce((s, l) => s + Number(l.cost_approx || 0), 0)
  const hasLineCost   = (lines || []).some(l => l.cost_approx != null)
  // Lignes pas encore lues : real_cost de la vue (même règle, calculée en base).
  const occurrenceCost = lines
    ? (hasLineCost ? lineCostSum : Number(ticket?.cost_approx || 0))
    : Number(ticket?.real_cost || 0)

  // Après une modification de coût/ligne, rafraîchir le détail ET les vues qui
  // agrègent les coûts par ligne : la liste (['tickets']) + son total de lignes
  // (['line-costs']) + le dashboard (['tickets','dashboard', …]).
  const refreshCostViews = () => {
    refetchLines()
    // ['ticket', id] : le titre de l'en-tête vient de tickets.quality_issue, que
    // syncOccurrenceTitle réaligne sur la 1re ligne à chaque modification.
    queryClient.invalidateQueries({ queryKey: ['ticket', id] })
    queryClient.invalidateQueries({ queryKey: ['tickets'] })
    queryClient.invalidateQueries({ queryKey: ['line-costs'] })
    queryClient.invalidateQueries({ queryKey: ['dashboard-lines'] })
    queryClient.invalidateQueries({ queryKey: ['line-costs-meeting'] })
    queryClient.invalidateQueries({ queryKey: ['meeting-lines'] })
  }

  const { data: globalPhotos, refetch: refetchGlobalPhotos } = useQuery({
    queryKey: ['ticket-photos-global', id],
    queryFn: async () => {
      const { data } = await supabase.from('ticket_photos').select('*').eq('ticket_id', id).is('line_id', null).order('created_at')
      return data || []
    },
    enabled: !!id,
  })

  const { data: plants } = useQuery({
    queryKey: ['plants'],
    queryFn: async () => {
      const data = await registriesApi.list('plants', { activeOnly: true }).catch(() => [])
      return data || []
    },
  })

  // Marques du référentiel, comme le formulaire de création (TicketModal) : même
  // clé et même forme en cache, repli sur la liste codée en dur si vide.
  const { data: brands } = useQuery({
    queryKey: ['brands'],
    queryFn: async () => {
      const data = await registriesApi.list('brands', { activeOnly: true }).catch(() => [])
      return data || []
    },
  })
  const brandOptions = brands?.length ? brands.map(b => b.name) : BRANDS

  const { data: creator } = useQuery({
    queryKey: ['ticket-creator', ticket?.created_by],
    queryFn: () => usersApi.get(ticket.created_by).then(r => r.data).catch(() => null),
    enabled: !!ticket?.created_by,
  })

  // Piste d'audit — journal des modifications de l'occurrence
  const { data: history } = useQuery({
    queryKey: ['ticket-history', id],
    // L'erreur reste avalée : le panneau n'a pas d'etat d'erreur, et un
    // journal vide se lit comme « rien ne s'est passé ». A reprendre le jour où
    // le panneau saura dire qu'il n'a pas pu lire — ce n'est pas la bascule
    // qui l'a introduit, et le corriger ici le cacherait dans ce commit.
    queryFn: () => occurrenceHistoryApi.list(id).catch(() => []),
    enabled: !!id,
  })

  const updateMut = useMutation({
    mutationFn: (payload) => ticketApi.update(id, payload),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['ticket', id] }); queryClient.invalidateQueries({ queryKey: ['ticket-history', id] }); refreshCostViews(); toast.success(t('common.save')) },
    onError: (e) => toast.error(errMsg(t, e)),
  })

  // Case « Notification envoyée » : enregistrée dès le clic, comme un
  // changement de statut, et non par le bouton Sauvegarder — cochée puis
  // oubliée, elle ferait lire « non envoyée » dans la liste. Mise à jour
  // optimiste : la case bascule tout de suite et revient si l'écriture échoue.
  const notifMut = useMutation({
    mutationFn: (sent) => ticketApi.update(id, { notification_sent: sent }),
    onMutate: async (sent) => {
      await queryClient.cancelQueries({ queryKey: ['ticket', id] })
      const before = queryClient.getQueryData(['ticket', id])?.notification_sent
      queryClient.setQueryData(['ticket', id], old => old && { ...old, notification_sent: sent })
      return { before }
    },
    onError: (e, _sent, ctx) => {
      queryClient.setQueryData(['ticket', id], old => old && { ...old, notification_sent: ctx?.before })
      toast.error(errMsg(t, e))
    },
    onSuccess: () => toast.success(t('common.save')),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['ticket', id] })
      queryClient.invalidateQueries({ queryKey: ['ticket-history', id] })
      queryClient.invalidateQueries({ queryKey: ['tickets'] })
    },
  })

  const addLineMut = useMutation({
    mutationFn: () => linesApi.create(id, {
      quality_issue: newLine.quality_issue || null,
      description:   newLine.description   || null,
      line_item:     newLine.line_item     || null,
      foliot_id:     newLine.foliot_id     || null,
      ref_so:        newLine.ref_so        || null,
      plant:         newLine.plant         || null,
      affected_qty:  newLine.affected_qty  ? Number(newLine.affected_qty) : null,
      total_qty:     newLine.total_qty     ? Number(newLine.total_qty)    : null,
      completion_type: newLine.completion_type || null,
      // `sort_order` n'est plus calculé ici : le chemin Supabase le pose à
      // partir des lignes déjà chargées, la couche API le calcule DANS sa
      // transaction — deux ajouts simultanés ne peuvent plus se donner le
      // même rang.
    }, { lignesExistantes: lines || [] }),
    onSuccess: () => {
      refreshCostViews()
      queryClient.invalidateQueries({ queryKey: ['ticket-history', id] })
      setAddingLine(false)
      setNewLine({ quality_issue:'', description:'', line_item:'', foliot_id:'', ref_so:'', plant:'', affected_qty:'', total_qty:'', completion_type:'' })
      toast.success(t('ticket.add_line'))
    },
    onError: (e) => toast.error(errMsg(t, e)),
  })

  const deleteLineMut = useMutation({
    // 1re ligne supprimée : la suivante donne le titre — resynchronisation
    // faite par l'adaptateur, ou par la transaction côté serveur.
    mutationFn: (lineId) => linesApi.remove(id, lineId, {
      supprimee: (lines || []).find(l => l.id === lineId),
    }),
    onSuccess: () => { refreshCostViews(); queryClient.invalidateQueries({ queryKey: ['ticket-history', id] }) },
    onError: (e) => toast.error(errMsg(t, e)),
  })

  // Le coût d'en-tête (cost_approx) n'est plus envoyé : il n'est modifiable nulle
  // part (case en lecture seule = somme des lignes). Renvoyé depuis la valeur lue
  // à l'ouverture, il pouvait écraser un coût modifié entre-temps.
  const handleSave = () => {
    const sc = scNumber.trim()
    updateMut.mutate({
      service_desk_notes: sdNotes || null,
      sc_number:          sc      || null,
    }, {
      onSuccess: () => setScNumber(sc),   // sinon le champ resterait « modifié »
    })
  }

  // Salvar edição dos campos de informação
  const handleSaveInfo = () => {
    // Date de réception obligatoire (NOT NULL en base ; elle fixe aussi l'année
    // et le mois fiscaux) : vidée, l'écriture échouait sur une erreur SQL brute.
    if (!infoDraft.issue_reception_date) {
      toast.error(t('referentials.required', { field: t('ticket.reception_date') }))
      return
    }
    // Texte libre : espaces de bord retirés, vide → NULL. Une chaîne vide en base
    // formait une valeur distincte de NULL dans les filtres et regroupements.
    const sc = (infoDraft.sc_number || '').trim()
    updateMut.mutate({
      ...infoDraft,
      project_name:       (infoDraft.project_name || '').trim() || null,
      brand:              infoDraft.brand || null,
      sc_number:          sc || null,
      delivery_date:      infoDraft.delivery_date || null,
      wish_delivery_date: infoDraft.wish_delivery_date || null,
      installer_needed:   infoDraft.installer_needed === '' ? null : infoDraft.installer_needed === 'yes',
      urgency:            infoDraft.urgency || null,
      comment:            infoDraft.comment || null,
    }, {
      // Le SC# est aussi éditable dans la carte Service Desk (scNumber) : sans
      // réalignement, il y paraîtrait modifié et « Enregistrer » y remettrait
      // l'ancienne valeur. Seulement si ce panneau l'a changé : sinon une saisie
      // en cours dans la carte (non enregistrée) serait effacée sans prévenir.
      onSuccess: () => {
        if (sc !== (ticket.sc_number || '').trim()) setScNumber(sc)
        setEditingInfo(false)
      },
    })
  }

  // ── Garde « modifications non enregistrées » ────────────────────────────
  // Réinitialise les champs Service Desk aux valeurs persistées (abandon des modifs).
  const resetFields = (tk) => {
    setSdNotes(tk.service_desk_notes || '')
    setScNumber(tk.sc_number || '')
    setEditingInfo(false)
  }

  const fieldsDirty = initialized && !!ticket && (
    (ticket.service_desk_notes || '') !== sdNotes    ||
    (ticket.sc_number          || '') !== scNumber
  )
  const isDirty = fieldsDirty || editingInfo

  // Confirme avant une action qui ferait perdre les modifications non enregistrées.
  const confirmDiscard = () => !isDirty || window.confirm(t('ticket.discard_confirm'))

  // Changement de statut : confirme, puis abandonne les modifs locales (retour
  // aux valeurs enregistrées) avant d'appliquer le nouveau statut.
  const changeStatus = (payload) => {
    if (!canEdit) return
    if (!confirmDiscard()) return
    if (ticket) resetFields(ticket)
    updateMut.mutate(payload)
  }

  // Navigation (bouton Retour) : confirme avant de quitter. Vers la revue hebdo,
  // renvoie aussi les filtres département/usine et le tri reçus pour restaurer la sélection.
  const goBack = () => {
    if (!confirmDiscard()) return
    if (fromMeeting) {
      const p = new URLSearchParams({ meetingId })
      const depts  = searchParams.get('depts')
      const plants = searchParams.get('plants')
      const sort   = searchParams.get('sort')
      if (depts)  p.set('depts',  depts)
      if (plants) p.set('plants', plants)
      if (sort)   p.set('sort',   sort)
      navigate(`/meetings?${p.toString()}`)
    } else {
      navigate(-1)
    }
  }

  // Avertit aussi lors d'un rechargement / fermeture d'onglet.
  useEffect(() => {
    if (!isDirty) return
    const handler = (e) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [isDirty])

  // Arrivée depuis une ligne précise (revue hebdo, `?line=`) : l'amener à
  // l'écran et la surligner quelques secondes. Une seule fois, dès que la
  // carte est rendue (occurrence et lignes chargées).
  const focusLineId = searchParams.get('line')
  const [highlightLineId, setHighlightLineId] = useState(null)
  const lineFocused = useRef(false)
  useEffect(() => {
    if (!focusLineId || lineFocused.current) return
    const el = document.getElementById(`line-${focusLineId}`)
    if (!el) return
    lineFocused.current = true
    el.scrollIntoView({ block: 'center' })
    setHighlightLineId(focusLineId)
  }, [focusLineId, ticket, lines])
  useEffect(() => {
    if (!highlightLineId) return
    const timer = setTimeout(() => setHighlightLineId(null), 3000)
    return () => clearTimeout(timer)
  }, [highlightLineId])

  if (isLoading) return <div className="flex-1 flex items-center justify-center"><Spinner size="lg" /></div>
  if (!ticket) return null

  const sc = SC[ticket.status] || SC.not_started

  const prev = prevStatus(ticket.status)
  const next = nextStatus(ticket.status)

  // ── Piste d'audit : libellés de champs & formatage des valeurs ────────────
  const FIELD_LABELS = {
    project_name: t('ticket.project_name'),        brand: t('ticket.brand'),
    sc_number: t('ticket.sc_number'),              issue_reception_date: t('ticket.reception_date'),
    delivery_date: t('ticket.delivery_date'),      wish_delivery_date: t('ticket.wish_delivery_date'),
    installer_needed: t('ticket.installer_needed'), urgency: t('ticket.urgency'),
    comment: t('ticket.comment'),                  root_cause: t('ticket.root_cause'),
    corrective_action: t('ticket.corrective_action'), service_desk_notes: t('ticket.step2'),
    notification_sent: t('ticket.notification_sent'),
    categories: t('ticket.categories'),            department: t('ticket.department'),
    cost_approx: t('ticket.cost'),                 cost_final: t('ticket.cost_final'),
    status: t('ticket.status'),                    quality_issue: t('ticket.issue'),
    // champs de ligne (occurrence_lines)
    description: t('ticket.description'),           line_item: t('ticket.line_item'),
    foliot_id: t('ticket.foliot_id'),              plant: t('ticket.plant'),
    ref_so: t('ticket.ref_so'),                    affected_qty: t('ticket.affected_qty'),
    total_qty: t('ticket.total_qty'),              completion_type: t('ticket.completion_type'),
    cost_furniture: t('ticket.cost_furniture'),    cost_freight: t('ticket.cost_freight'),
    cost_install: t('ticket.cost_install'),        supplier_credit: t('ticket.supplier_credit'),
    // événements
    line_added: t('ticket.line_added'),            line_removed: t('ticket.line_removed'),
  }
  const isLineField = (f) => typeof f === 'string' && f.startsWith('line:')
  const fieldLabel = (f) => {
    if (isLineField(f)) { const base = f.slice(5); return `${t('ticket.line_n')} · ${FIELD_LABELS[base] || base}` }
    return FIELD_LABELS[f] || f
  }
  const MONEY_FIELDS = ['cost_approx','cost_final','cost_furniture','cost_freight','cost_install','supplier_credit']
  const histValue = (field, val) => {
    const f = isLineField(field) ? field.slice(5) : field
    if (val === null || val === undefined || val === '') return '—'
    if (f === 'urgency') return URGENCY_LBL[val] || val
    if (f === 'installer_needed' || f === 'notification_sent') return val === 'true' ? t('common.yes') : val === 'false' ? t('common.no') : val
    if (['issue_reception_date','delivery_date','wish_delivery_date','sd_completed_at'].includes(f)) return formatDate(val)
    if (f === 'status') return t(`status.${val}`)
    if (MONEY_FIELDS.includes(f)) { const n = Number(val); return Number.isFinite(n) ? money(n) : val }
    return String(val)
  }

  return (
    <>
      <PageHeader
        title={ticket.quality_issue || `SC# ${ticket.sc_number}`}
        subtitle={`${ticket.occurrence_no ? `#${ticket.occurrence_no} · ` : ''}SC# ${ticket.sc_number || '—'} · ${formatDate(ticket.issue_reception_date)}`}
        actions={
          <div className="flex gap-2">
            <button className="btn-ghost" onClick={goBack}>
              <i className="ti ti-arrow-left" aria-hidden="true" /> {t('ticket.back')}
            </button>
            {canEdit && (
              <button className="btn-primary" onClick={handleSave} disabled={updateMut.isPending}>
                <i className="ti ti-device-floppy" aria-hidden="true" /> {updateMut.isPending ? t('common.loading') : t('ticket.save')}
              </button>
            )}
          </div>
        }
      />

      {/* Banner read-only para Utilisateur */}
      {!canEdit && (
        <div className="mx-5 mt-3 flex items-center gap-2 px-4 py-2 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-300 text-xs">
          <i className="ti ti-lock text-sm" aria-hidden="true" />
          {t('ticket.readonly_notice')}
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-5 bg-gray-50 dark:bg-[#0D1117]">
        <div className="grid gap-4 max-w-6xl" style={{ gridTemplateColumns:'1fr 1fr' }}>

          {/* ── COL 1 ── */}
          <div className="flex flex-col gap-4">

            {/* Status + workflow */}
            <div className="card">
              <SectionHeader icon="ti-circle-check" title={t('ticket.status')}
                right={<span className="text-xs px-2 py-0.5 rounded-full font-medium" style={{ background:sc.bg, color:sc.color }}>{t(`status.${ticket.status}`)}</span>}
              />
              <div className="px-4 py-3 flex gap-2 flex-wrap">
                {STATUS_OPTS.map(s => (
                  <button key={s}
                    onClick={() => changeStatus({ status: s })}
                    disabled={!canEdit}
                    className="flex-1 py-1.5 px-1 rounded-lg text-xs font-medium transition-all"
                    style={{
                      // Largeur mini : la rangée passe sur deux lignes (flex-wrap)
                      // plutôt que d'écraser les libellés des 6 statuts.
                      minWidth:   92,
                      cursor:     canEdit ? 'pointer' : 'default',
                      border:     ticket.status === s ? '1px solid #2563eb' : '1px solid ' + (isDark ? '#374151' : '#e5e7eb'),
                      background: ticket.status === s ? '#2563eb' : (isDark ? '#161B22' : '#fff'),
                      color:      ticket.status === s ? '#fff' : (isDark ? '#9ca3af' : '#6b7280'),
                      fontSize:   10,
                      opacity:    !canEdit && ticket.status !== s ? 0.5 : 1,
                    }}>
                    {t(`status.${s}`)}
                  </button>
                ))}
              </div>

              {/* Botões avançar / recuar — só para editors */}
              {canEdit && (
                <div className="px-4 pb-3 flex flex-col gap-2">
                  {/* Avançar */}
                  {ticket.status === 'not_started' && (
                    <button onClick={() => changeStatus({ status: 'service_desk' })} className="btn-primary text-xs w-full justify-center">
                      <i className="ti ti-send text-xs" aria-hidden="true" /> {t('ticket.submit_to_sd')}
                    </button>
                  )}
                  {['service_desk','sd_waiting_info'].includes(ticket.status) && (
                    <button onClick={() => changeStatus({ status: 'quality_meeting', sd_completed_at: new Date().toISOString() })} className="btn-primary text-xs w-full justify-center" style={{ background:'#1D9E75' }}>
                      <i className="ti ti-send text-xs" aria-hidden="true" /> {t('ticket.submit_to_qm')}
                    </button>
                  )}
                  {/* Le Service Desk met l'occurrence en attente d'information */}
                  {ticket.status === 'service_desk' && (
                    <button onClick={() => changeStatus({ status: 'sd_waiting_info' })}
                      className="btn-ghost text-xs w-full justify-center"
                      style={{ border: '1px solid ' + (isDark ? '#374151' : '#e5e7eb') }}>
                      <i className="ti ti-hourglass text-xs" aria-hidden="true" /> {t('ticket.mark_waiting_info')}
                    </button>
                  )}
                  {ticket.status === 'quality_meeting' && (
                    <button onClick={() => changeStatus({ status: 'completed' })} className="btn-primary text-xs w-full justify-center" style={{ background:'#1D9E75' }}>
                      <i className="ti ti-circle-check text-xs" aria-hidden="true" /> {t('ticket.mark_completed')}
                    </button>
                  )}
                  {/* Recuar status */}
                  {prev && ticket.status !== 'cancelled' && (
                    <button
                      onClick={() => changeStatus({ status: prev })}
                      disabled={updateMut.isPending}
                      className="btn-ghost text-xs w-full justify-center"
                      style={{ border: '1px solid ' + (isDark ? '#374151' : '#e5e7eb') }}
                    >
                      <i className="ti ti-chevron-left text-xs" aria-hidden="true" />
                      {t('ticket.revert_to')} {t(`status.${prev}`)}
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Global info */}
            <div className="card">
              <SectionHeader icon="ti-info-circle" title={t('ticket.informations')}
                right={
                  canEdit && !editingInfo ? (
                    <button className="btn-ghost text-xs py-0.5 px-2" onClick={() => {
                      setInfoDraft({
                        project_name: ticket.project_name || '',
                        brand:   ticket.brand   || '',
                        sc_number: ticket.sc_number || '',
                        issue_reception_date: ticket.issue_reception_date || '',
                        delivery_date: ticket.delivery_date || '',
                        wish_delivery_date: ticket.wish_delivery_date || '',
                        installer_needed: ticket.installer_needed === true ? 'yes' : ticket.installer_needed === false ? 'no' : '',
                        urgency: ticket.urgency || '',
                        comment: ticket.comment || '',
                      })
                      setEditingInfo(true)
                    }}>
                      <i className="ti ti-edit text-xs" aria-hidden="true" /> {t('common.edit')}
                    </button>
                  ) : null
                }
              />
              <div className="px-4 py-2">
                {editingInfo && infoDraft ? (
                  <div className="space-y-2">
                    {[
                      ['project_name', t('ticket.project_name')],
                      ['brand',    t('ticket.brand')],
                      ['sc_number',t('ticket.sc_number')],
                    ].map(([key, label]) => (
                      <div key={key}>
                        <label className="label">{label}</label>
                        {key === 'brand' ? (
                          // Liste du référentiel, comme à la création (texte libre
                          // avant : fautes de frappe = marques en double). La marque
                          // enregistrée reste proposée même absente du référentiel
                          // (code historique importé), pour ne pas être perdue.
                          <select className="input text-xs" value={infoDraft.brand || ''} onChange={e => setInfoDraft(d => ({ ...d, brand: e.target.value }))}>
                            <option value="">—</option>
                            {ticket.brand && !brandOptions.includes(ticket.brand) && <option value={ticket.brand}>{ticket.brand}</option>}
                            {brandOptions.map(b => <option key={b} value={b}>{b}</option>)}
                          </select>
                        ) : (
                          <input className="input text-xs" value={infoDraft[key] || ''} onChange={e => setInfoDraft(d => ({ ...d, [key]: e.target.value }))} />
                        )}
                      </div>
                    ))}
                    <div>
                      <label className="label">{t('ticket.reception_date')}</label>
                      <input className="input text-xs" type="date" value={infoDraft.issue_reception_date?.slice(0,10) || ''} onChange={e => setInfoDraft(d => ({ ...d, issue_reception_date: e.target.value }))} />
                    </div>
                    <div>
                      <label className="label">{t('ticket.delivery_date')}</label>
                      <input className="input text-xs" type="date" value={infoDraft.delivery_date?.slice(0,10) || ''} onChange={e => setInfoDraft(d => ({ ...d, delivery_date: e.target.value }))} />
                    </div>
                    <div>
                      <label className="label">{t('ticket.wish_delivery_date')}</label>
                      <input className="input text-xs" type="date" value={infoDraft.wish_delivery_date?.slice(0,10) || ''} onChange={e => setInfoDraft(d => ({ ...d, wish_delivery_date: e.target.value }))} />
                    </div>
                    <div>
                      <label className="label">{t('ticket.installer_needed')}</label>
                      <select className="input text-xs" value={infoDraft.installer_needed} onChange={e => setInfoDraft(d => ({ ...d, installer_needed: e.target.value }))}>
                        <option value="">—</option>
                        <option value="yes">{t('common.yes')}</option>
                        <option value="no">{t('common.no')}</option>
                      </select>
                    </div>
                    <div>
                      <label className="label">{t('ticket.urgency')}</label>
                      <select className="input text-xs" value={infoDraft.urgency} onChange={e => setInfoDraft(d => ({ ...d, urgency: e.target.value }))}>
                        <option value="">—</option>
                        {URGENCIES.map(u => <option key={u} value={u}>{URGENCY_LBL[u]}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="label">{t('ticket.comment')}</label>
                      <textarea className="input text-xs" rows={2} value={infoDraft.comment} onChange={e => setInfoDraft(d => ({ ...d, comment: e.target.value }))} />
                    </div>
                    <div className="flex justify-end gap-2 pt-1">
                      <button onClick={() => setEditingInfo(false)} className="btn-ghost text-xs">{t('common.cancel')}</button>
                      <button onClick={handleSaveInfo} disabled={updateMut.isPending} className="btn-primary text-xs">{t('common.save')}</button>
                    </div>
                  </div>
                ) : (
                  <>
                    {[
                      [t('ticket.occurrence_no'),  ticket.occurrence_no ? `#${ticket.occurrence_no}` : null],
                      [t('ticket.project_name'),   ticket.project_name],
                      [t('ticket.created_by'),     creator?.full_name],
                      [t('ticket.brand'),           ticket.brand],
                      [t('ticket.sc_number'),       ticket.sc_number],
                      [t('ticket.reception_date'),  formatDate(ticket.issue_reception_date)],
                      [t('ticket.delivery_date'),   ticket.delivery_date ? formatDate(ticket.delivery_date) : null],
                      [t('ticket.wish_delivery_date'), ticket.wish_delivery_date ? formatDate(ticket.wish_delivery_date) : null],
                      [t('ticket.installer_needed'), ticket.installer_needed === true ? t('common.yes') : ticket.installer_needed === false ? t('common.no') : null],
                      [t('ticket.urgency'),         URGENCY_LBL[ticket.urgency] || null],
                      [t('ticket.comment'),         ticket.comment],
                    ].filter(([,v]) => v).map(([label, value]) => (
                      <div key={label} className="flex justify-between items-center py-1.5 border-b border-gray-50 dark:border-gray-800 text-xs">
                        <span className="text-gray-400">{label}</span>
                        <span className="text-gray-900 dark:text-gray-100">{value}</span>
                      </div>
                    ))}
                  </>
                )}
              </div>
            </div>

            {/* SD Notes */}
            {['service_desk','sd_waiting_info','quality_meeting','completed'].includes(ticket.status) && (
              <div className="card">
                <SectionHeader icon="ti-notes" title={t('ticket.step2')} />
                <div className="px-4 py-3 flex flex-col gap-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="label">{t('ticket.sc_number')}</label>
                      <input value={scNumber} onChange={e => setScNumber(e.target.value)}
                        disabled={!canEdit} placeholder="SC#..."
                        className="input text-xs disabled:opacity-60 disabled:cursor-not-allowed" />
                      {/* Enregistrée au clic (notifMut) ; un clic pendant
                          l'écriture est ignoré plutôt que de griser la case. */}
                      <label className={`mt-2 flex items-center gap-2 px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-[#0D1117] text-xs text-gray-700 dark:text-gray-300 ${canEdit ? 'cursor-pointer' : 'opacity-60 cursor-not-allowed'}`}>
                        <input type="checkbox" className="accent-blue-600 w-3.5 h-3.5 cursor-pointer disabled:cursor-not-allowed"
                          checked={!!ticket.notification_sent} disabled={!canEdit}
                          onChange={e => { if (!notifMut.isPending) notifMut.mutate(e.target.checked) }} />
                        {t('ticket.notification_sent')}
                      </label>
                    </div>
                    <div>
                      <label className="label">{t('ticket.cost')}</label>
                      <div className="input text-xs flex items-center bg-gray-50 dark:bg-gray-800/50 cursor-not-allowed">
                        {money(occurrenceCost)}
                      </div>
                      {hasLineCost && <p className="text-[11px] text-gray-400 mt-1">{t('ticket.cost_from_lines')}</p>}
                    </div>
                  </div>
                  <div>
                    <label className="label">{t('ticket.sd_notes')}</label>
                    <textarea rows={3} value={sdNotes} onChange={e => setSdNotes(e.target.value)}
                      disabled={!canEdit}
                      placeholder={t('ticket.sd_notes_placeholder')}
                      className="input resize-y text-xs disabled:opacity-60 disabled:cursor-not-allowed" />
                  </div>
                </div>
              </div>
            )}

            {/* History — piste d'audit append-only : chaque modification (même annulée).
                Colonne date : flex-shrink-0 + largeur mini de l'horodatage le plus large
                (« 2026-06-28 00 h 00 » ≈ 121 px). Avec un simple min-w-20, une entrée
                longue écrasait la colonne à 80 px et l'heure débordait sur le texte. */}
            <div className="card">
              <SectionHeader icon="ti-history" title={t('ticket.history')}
                right={<span className="text-xs text-gray-400">{(history || []).length}</span>} />
              <div className="px-4 py-2 max-h-96 overflow-y-auto">
                {(history || []).map(h => {
                  const isEvent = h.field === 'line_added' || h.field === 'line_removed'
                  const dot = h.field === 'line_removed' ? '#ef4444' : h.field === 'line_added' ? '#22c55e' : '#2563eb'
                  return (
                  <div key={h.id} className="flex gap-3 py-2 border-b border-gray-50 dark:border-gray-800 text-xs">
                    <div className="w-2 h-2 rounded-full mt-1 flex-shrink-0" style={{ background: dot }} />
                    <div className="text-gray-400 min-w-32 flex-shrink-0 whitespace-nowrap">{formatDateTime(h.changed_at)}</div>
                    <div className="text-gray-600 dark:text-gray-300 min-w-0">
                      <span className="font-medium text-gray-700 dark:text-gray-200">{fieldLabel(h.field)}</span>
                      {isEvent ? (
                        <span className="ml-1 text-gray-900 dark:text-gray-100 break-words">{h.new_value || h.old_value || '—'}</span>
                      ) : (
                        <>
                          <span className="mx-1 text-gray-400 line-through break-words">{histValue(h.field, h.old_value)}</span>
                          <i className="ti ti-arrow-right text-gray-400 text-[10px]" aria-hidden="true" />
                          <span className="ml-1 text-gray-900 dark:text-gray-100 break-words">{histValue(h.field, h.new_value)}</span>
                        </>
                      )}
                      {h.note && <span className="text-gray-400 italic"> — {h.note}</span>}
                      {h.changed_by_profile?.full_name && <span className="text-gray-400"> · {h.changed_by_profile.full_name}</span>}
                    </div>
                  </div>
                )})}
                {/* Ligne de création — toujours en bas */}
                <div className="flex gap-3 py-2 text-xs">
                  <div className="w-2 h-2 rounded-full mt-1 flex-shrink-0" style={{ background:'#9ca3af' }} />
                  <div className="text-gray-400 min-w-32 flex-shrink-0 whitespace-nowrap">{formatDate(ticket.issue_reception_date)}</div>
                  <div className="text-gray-600 dark:text-gray-300">
                    {t('ticket.created')}{creator?.full_name ? ` · ${creator.full_name}` : ''} · SC# {ticket.sc_number || '—'}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* ── COL 2 ── */}
          <div className="flex flex-col gap-4">
            <div className="card">
              <SectionHeader icon="ti-list-details" title={`${t('ticket.lines')} (${(lines || []).length})`}
                right={
                  canEdit ? (
                    <button onClick={() => setAddingLine(!addingLine)} className="btn-ghost text-xs py-1 px-2">
                      <i className={`ti ${addingLine ? 'ti-x' : 'ti-plus'} text-xs`} aria-hidden="true" /> {t('ticket.add_line')}
                    </button>
                  ) : null
                }
              />
              <div className="px-4 py-3">
                {addingLine && canEdit && (
                  <div className="border border-blue-200 dark:border-blue-800 rounded-lg p-3 mb-3 bg-blue-50/30 dark:bg-blue-900/10">
                    <div className="text-xs font-medium text-blue-600 dark:text-blue-400 mb-2">{t('ticket.line_n')} {(lines || []).length + 1} — {t('ticket.new_badge')}</div>
                    <div className="grid grid-cols-2 gap-2">
                      <div className="col-span-2">
                        <label className="label">{t('ticket.issue')} *</label>
                        <input className="input text-xs" value={newLine.quality_issue} onChange={e => setNewLine(f => ({...f, quality_issue: e.target.value}))} placeholder="Description..." />
                      </div>
                      <div className="col-span-2">
                        <label className="label">{t('ticket.description')}</label>
                        <textarea className="input text-xs" rows={2} value={newLine.description} onChange={e => setNewLine(f => ({...f, description: e.target.value}))} />
                      </div>
                      <div>
                        <label className="label">{t('ticket.line_item')}</label>
                        <input className="input text-xs" value={newLine.line_item} onChange={e => setNewLine(f => ({...f, line_item: e.target.value}))} />
                      </div>
                      <div>
                        <label className="label">{t('ticket.foliot_id')}</label>
                        <input className="input text-xs" value={newLine.foliot_id} onChange={e => setNewLine(f => ({...f, foliot_id: e.target.value}))} />
                      </div>
                      <div>
                        <label className="label">{t('ticket.plant')}</label>
                        <select className="input text-xs" value={newLine.plant} onChange={e => setNewLine(f => ({...f, plant: e.target.value}))}>
                          <option value="">—</option>{(plants || []).map(p => <option key={p.id} value={p.name}>{p.name}</option>)}
                        </select>
                      </div>
                      <div>
                        <label className="label">{t('ticket.affected_qty')}</label>
                        <input className="input text-xs" type="number" value={newLine.affected_qty} onChange={e => setNewLine(f => ({...f, affected_qty: e.target.value}))} />
                      </div>
                      <div>
                        <label className="label">{t('ticket.total_qty')}</label>
                        <input className="input text-xs" type="number" value={newLine.total_qty} onChange={e => setNewLine(f => ({...f, total_qty: e.target.value}))} />
                      </div>
                      <div className="col-span-2">
                        <label className="label">{t('ticket.completion_type')}</label>
                        <select className="input text-xs" value={newLine.completion_type} onChange={e => setNewLine(f => ({...f, completion_type: e.target.value}))}>
                          <option value="">—</option>
                          <option value="complete">{t('ticket.complete_product')}</option>
                          <option value="parts">{t('ticket.parts_only')}</option>
                        </select>
                      </div>
                    </div>
                    <div className="flex justify-end gap-2 mt-2">
                      <button onClick={() => setAddingLine(false)} className="btn-ghost text-xs">{t('common.cancel')}</button>
                      <button onClick={() => addLineMut.mutate()} disabled={!newLine.quality_issue} className="btn-primary text-xs disabled:opacity-40">
                        {addLineMut.isPending ? <Spinner size="sm" /> : t('common.add')}
                      </button>
                    </div>
                  </div>
                )}
                {(lines || []).map(line => (
                  <LineCard key={line.id} line={line} occurrenceId={id}
                    onUpdate={refreshCostViews} onDelete={(lineId) => deleteLineMut.mutate(lineId)}
                    plants={plants} status={ticket.status} t={t} canEdit={canEdit} onView={setLightbox}
                    highlighted={highlightLineId != null && String(line.id) === highlightLineId} />
                ))}
                {(lines || []).length === 0 && !addingLine && (
                  <div className="text-center py-6 text-xs text-gray-400">{t('common.no_results')}</div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {lightbox && <Lightbox url={lightbox} onClose={() => setLightbox(null)} />}
    </>
  )
}
