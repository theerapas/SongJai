import { useId, useState } from 'react';
import { Activity, ArrowDownToLine, ArrowUpRight, ChevronRight, DoorOpen, History, Radar, Search, WifiOff } from 'lucide-react';
import { csvEvents } from './data/model.ts';
import type { AlarmLevel, AlertEvent, Target } from './data/model.ts';

const alarmLabels: Record<AlarmLevel, string> = { normal: 'Normal', warning: 'Warning', critical: 'Critical', unknown: 'Unknown' };
const time = (at: number) => new Date(at).toLocaleTimeString('en-GB', {timeZone:'Asia/Bangkok', hour12:false});
const relative = (at: number, now: number) => { const s = Math.max(0, Math.floor((now-at)/1000)); return s < 3 ? 'Now' : s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s/60)}m ago` : `${Math.floor(s/3600)}h ago`; };
function Badge({level, children}: {level:string; children:React.ReactNode}) { return <span className={`badge ${level}`}><span className={`status-dot ${level}`} />{children}</span>; }
export function RadarMap({ targets, selected, onSelect, unavailable, feed, device }: { targets: Target[]; selected: string; onSelect: (id: string) => void; unavailable: boolean; feed: string; device?: string }) {
  const id = useId().replaceAll(':', '');
  const mapPoint = (point: { x: number; y: number }) => ({ x: 360 + point.x * 70, y: 410 - point.y * 56 });
  // Someone can be outside the drawn area, so say when they are.
  const hidden = unavailable ? 0 : targets.map(mapPoint).filter((p) => p.x < 65 || p.x > 655 || p.y < 50 || p.y > 410).length;
  return <div className={`radar-map ${unavailable ? 'unavailable' : ''}`}><div className="map-top-label"><span className="crosshair-corner" />{device ? <>RADAR AXES NOT MAPPED<span>{hidden ? `${hidden} OUTSIDE THIS VIEW` : ''}</span></> : <>NORTH SECTOR<span>6.0 × 8.0 m <span className="muted">/ DEMO</span></span></>}</div><svg viewBox="0 0 720 464" role="group" aria-label={device ? `Radar map for ${device}. Its real directions are not mapped yet.${hidden ? ` ${hidden} outside this view.` : ''}` : 'Illustrative radar map. Targets and restricted zone are simulated; physical orientation is unverified.'}>
    <defs><pattern id={`grid-${id}`} width="35" height="28" patternUnits="userSpaceOnUse"><path d="M 35 0 L 0 0 0 28" fill="none" stroke="#26372f" strokeWidth="0.5" /></pattern><radialGradient id={`glow-${id}`} cx="50%" cy="100%" r="95%"><stop offset="0%" stopColor="#9eecc1" stopOpacity="0.1" /><stop offset="100%" stopColor="#9eecc1" stopOpacity="0" /></radialGradient><linearGradient id={`sweep-${id}`} x1="0" y1="1" x2="1" y2="0"><stop offset="0" stopColor="#b7f7d2" stopOpacity="0" /><stop offset="1" stopColor="#b7f7d2" stopOpacity="0.075" /></linearGradient><clipPath id={`clip-${id}`}><rect x="65" y="50" width="590" height="360" /></clipPath></defs>
    <rect x="65" y="50" width="590" height="360" fill={`url(#grid-${id})`} />
    <g clipPath={`url(#clip-${id})`} opacity={unavailable ? 0.3 : 1}>
      <rect x="65" y="50" width="590" height="360" fill={`url(#glow-${id})`} />
      {[1, 2, 3, 4, 5, 6].map((ring) => <circle key={ring} cx="360" cy="410" r={ring * 60} fill="none" stroke="#53715e" strokeWidth="0.7" opacity="0.35" />)}
      {[-60, -30, 0, 30, 60].map((angle) => <line key={angle} x1="360" y1="410" x2={360 + Math.sin(angle * Math.PI / 180) * 420} y2={410 - Math.cos(angle * Math.PI / 180) * 420} stroke="#547760" strokeWidth="0.6" strokeDasharray="3 7" opacity="0.35" />)}
      {!unavailable && <path className="radar-sweep" d="M360 410 L92 154 A370 370 0 0 1 492 68 Z" fill={`url(#sweep-${id})`} />}
      {!device && <><rect x="279.5" y="107.6" width="161" height="112" rx="3" fill="#c49d61" fillOpacity="0.045" stroke="#8d754e" strokeDasharray="5 5" strokeOpacity="0.65" />
      <text x="360" y="138" className="zone-label" textAnchor="middle">RESTRICTED</text><text x="360" y="154" className="zone-sublabel" textAnchor="middle">DEMO ZONE</text>
      <rect x="116" y="79" width="488" height="308" rx="4" fill="none" stroke="#789d84" strokeOpacity="0.22" strokeDasharray="2 5" />
      <text x="129" y="99" className="plot-label">MONITORED AREA</text></>}
      {targets.map((target, i) => { const point = mapPoint(target); return <g key={target.id} className={`radar-target ${selected === target.id ? 'selected' : ''}`} role="button" tabIndex={unavailable ? -1 : 0} aria-disabled={unavailable} aria-label={`Select target ${target.id}, x ${target.x.toFixed(2)}, y ${target.y.toFixed(2)} metres`} onClick={() => !unavailable && onSelect(target.id)} onKeyDown={(event) => { if (!unavailable && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onSelect(target.id); } }}>
        <path d={target.trail.map((p, index) => { const mapped = mapPoint(p); return `${index ? 'L' : 'M'}${mapped.x} ${mapped.y}`; }).join(' ')} fill="none" stroke={i === 1 ? '#d0c4f9' : '#b5f5cf'} strokeWidth="1.5" opacity="0.35" />
        <circle cx={point.x} cy={point.y} r="23" fill="#b5f5cf" fillOpacity="0.035" stroke="#b5f5cf" strokeOpacity={selected === target.id ? '0.3' : '0.1'} />
        <circle cx={point.x} cy={point.y} r="11" fill="#b5f5cf" fillOpacity="0.09" stroke="#b5f5cf" strokeOpacity="0.4" />
        <circle cx={point.x} cy={point.y} r="4" fill={i === 1 ? '#d0c4f9' : '#b5f5cf'} /><circle cx={point.x} cy={point.y} r="28" fill="transparent" />
        <rect x={point.x + 17} y={point.y - 27} width="53" height="22" rx="4" fill="#1e3027" stroke="#3d5b47" strokeWidth="0.6" /><text x={point.x + 43.5} y={point.y - 12} className="target-label" textAnchor="middle">{target.id}</text>
      </g>; })}
    </g>
    {[0, 1, 2, 3, 4, 5, 6].map((m) => <text key={m} x="49" y={414 - m * 56} className="axis-label" textAnchor="end">{m}m</text>)}
    {[-4, -2, 0, 2, 4].map((m) => <text key={m} x={360 + m * 70} y="443" className="axis-label" textAnchor="middle">{m}m</text>)}
    <line x1="65" y1="410" x2="655" y2="410" stroke="#45634e" strokeWidth="0.7" />
    <path d="M65 64V50h14 M641 50h14v14 M65 396v14h14 M641 410h14v-14" fill="none" stroke="#749a7e" strokeWidth="1" />
    <g><circle cx="360" cy="410" r="15" fill="#16271e" stroke="#496c53" /><path d="M354 413a6 6 0 0 1 12 0 M350 409a11 11 0 0 1 20 0" fill="none" stroke="#b5f5cf" strokeWidth="1.3" /><circle cx="360" cy="416" r="1.8" fill="#b5f5cf" /></g>
    <text x="388" y="417" className="sensor-label">RADAR ORIGIN</text>
  </svg>{unavailable && <div className="map-unavailable"><WifiOff size={22} /><strong>{feed === 'online' ? 'Radar unavailable' : 'Tracking unavailable'}</strong><span>{feed === 'online' || !targets.length ? 'Area occupancy is unknown' : 'Last known positions · awaiting fresh data'}</span></div>}</div>;
}

export function EventLog({ events, now, full, onViewAll, device }: { events: AlertEvent[]; now: number; full: boolean; onViewAll: () => void; device?: string }) {
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const filtered = events.filter((event) => (filter === 'all' || event.level === filter) && `${event.title} ${event.detail} ${event.source}`.toLowerCase().includes(query.toLowerCase()));
  const visible = full ? filtered : filtered.slice(0, 4);
  function download() {
    const url = URL.createObjectURL(new Blob([csvEvents(filtered)], { type: 'text/csv;charset=utf-8;' }));
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = device ? `${device}-events.csv` : 'songjai-simulated-events.csv'; anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <section className="panel events-panel"><div className="panel-heading"><div className="panel-title"><span className="panel-icon"><History size={17} /></span><h2>{'Events'}</h2><span className="count-label">{events.length}</span></div><div className="panel-actions"><button className="text-button" onClick={full ? download : onViewAll}>{full ? 'Export CSV' : 'View all events'}{full ? <ArrowDownToLine size={14} /> : <ArrowUpRight size={14} />}</button></div></div>
    {full && <div className="event-tools"><div className="filter-tabs" role="group" aria-label="Filter severity">{['all', 'critical', 'warning', 'normal', 'unknown'].map((item) => <button key={item} aria-pressed={filter === item} className={filter === item ? 'active' : ''} onClick={() => setFilter(item)}>{item === 'all' ? 'All events' : alarmLabels[item as AlarmLevel]}</button>)}</div><label className="search-input"><Search size={15} /><input aria-label="Search events" placeholder="Search events…" value={query} onChange={(event) => setQuery(event.target.value)} /></label></div>}
    <div className="event-table-wrap"><table className="event-table"><thead><tr><th>EVENT</th><th>SEVERITY</th><th>SOURCE</th><th>TIME <span className="muted">(UTC+7)</span></th><th><span className="sr-only">Details</span></th></tr></thead><tbody>{visible.map((event) => <EventRow key={event.id} event={event} now={now} expanded={expanded === event.id} onToggle={() => setExpanded(expanded === event.id ? null : event.id)} />)}</tbody></table>{!visible.length && <div className="empty-state"><Search size={24} /><h3>No matching events</h3><p>Try another severity or search term.</p></div>}</div>
    {full && <div className="table-footer">{filtered.length} / {events.length} events</div>}
  </section>;
}

function EventRow({ event, now, expanded, onToggle }: { event: AlertEvent; now: number; expanded: boolean; onToggle: () => void }) {
  const Icon = event.source === 'Door sensor' ? DoorOpen : event.source === 'Radar' ? Radar : Activity;
  return <><tr><td><span className={`event-icon ${event.level}`}><Icon size={15} /></span><span className="event-name">{event.title}</span></td><td><Badge level={event.level}>{alarmLabels[event.level]}</Badge></td><td className="event-source">{event.source}</td><td className="event-time">{time(event.at)}<span>{relative(event.at, now)}</span></td><td><button className="icon-button" aria-label={`Details: ${event.title}`} aria-expanded={expanded} onClick={onToggle}><ChevronRight className={expanded ? 'rotated' : ''} size={16} /></button></td></tr>{expanded && <tr className="event-detail-row"><td colSpan={5}>{event.detail}</td></tr>}</>;
}

