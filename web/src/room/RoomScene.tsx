import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { Line } from '@react-three/drei';
import { CanvasTexture, Color, Euler, MathUtils, PerspectiveCamera, Quaternion } from 'three';
import type { Group, PointLight } from 'three';
import type { MutableRefObject } from 'react';
import type { AlarmLevel, DashboardState, FeedStatus } from '../data/model.ts';
import type { Look, Station } from './navigation.ts';
import { createScreenTexture, drawScreen, labelTexture, surfaceTexture } from './textures.ts';

type Vec3 = [number, number, number];
type SceneProps = {
  state: DashboardState; feed: FeedStatus; look: MutableRefObject<Look>;
  atmosphere: boolean; lowQuality: boolean; onInteract: (station: Station) => void;
  onHover: (station: Station | null) => void; onSettled: (settled: boolean) => void;
};
const alarmColors: Record<AlarmLevel, string> = { normal: '#90bd7d', warning: '#d1a05c', critical: '#eb5b3f', unknown: '#9daba1' };

function Block({ position = [0, 0, 0], size, color = '#383938', rotation, map, metal = 0.15, ...props }: {
  position?: Vec3; size: Vec3; color?: string; rotation?: Vec3; map?: CanvasTexture; metal?: number;
}) {
  return <mesh position={position} rotation={rotation} castShadow receiveShadow {...props}><boxGeometry args={size} /><meshStandardMaterial color={color} map={map} roughness={0.92} metalness={metal} /></mesh>;
}
function Plaque({ position, rotation, map, size = [1, 0.37] }: { position: Vec3; rotation?: Vec3; map: CanvasTexture; size?: [number, number] }) {
  return <mesh position={position} rotation={rotation}><planeGeometry args={size} /><meshStandardMaterial map={map} roughness={1} emissive="#8a8c88" emissiveMap={map} emissiveIntensity={0.2} /></mesh>;
}
function Cable({ points, color = '#1b1c1b', width = 2 }: { points: Vec3[]; color?: string; width?: number }) {
  return <Line points={points} color={color} lineWidth={width} />;
}

function HeadCamera({ look, immediate, onSettled }: { look: MutableRefObject<Look>; immediate: boolean; onSettled: (settled: boolean) => void }) {
  const { camera } = useThree();
  const desired = useMemo(() => new Quaternion(), []);
  const euler = useMemo(() => new Euler(0, 0, 0, 'YXZ'), []);
  const previousLook = useRef<Look | null>(null);
  const previousReady = useRef<boolean | null>(null);
  useFrame((_, delta) => {
    if (previousLook.current !== look.current) { previousLook.current = look.current; previousReady.current = null; }
    euler.set(look.current.pitch, look.current.yaw, 0, 'YXZ'); desired.setFromEuler(euler);
    const amount = immediate ? 1 : 1 - Math.exp(-Math.min(delta, 0.1) * 8);
    camera.quaternion.slerp(desired, amount);
    if (camera instanceof PerspectiveCamera) {
      camera.fov = MathUtils.lerp(camera.fov, look.current.fov, amount);
      camera.updateProjectionMatrix();
    }
    const ready = camera.quaternion.angleTo(desired) < 0.012 && (!(camera instanceof PerspectiveCamera) || Math.abs(camera.fov - look.current.fov) < 0.25);
    if (previousReady.current !== ready) { previousReady.current = ready; onSettled(ready); }
  });
  return null;
}

function Monitor({ position, rotation = [0, 0, 0], size = 1, screen, title, onClick, onHover }: {
  position: Vec3; rotation?: Vec3; size?: number; screen: CanvasTexture; title: CanvasTexture; onClick: () => void; onHover: (hovered: boolean) => void;
}) {
  return <group position={position} rotation={rotation} scale={size} onPointerOver={(event) => { event.stopPropagation(); onHover(true); }} onPointerOut={() => onHover(false)} onClick={(event) => { if (event.delta < 5) { event.stopPropagation(); onClick(); } }}>
    <Block position={[0, 0.02, -0.18]} size={[1.68, 1.18, 0.69]} color="#373837" metal={0.05} />
    <Block position={[0, -0.05, 0.18]} size={[1.53, 0.98, 0.12]} color="#1a1b1a" />
    <mesh position={[-0.015, 0.035, 0.248]}><planeGeometry args={[1.35, 0.9]} /><meshBasicMaterial map={screen} toneMapped={false} /></mesh>
    <Block position={[0, -0.63, -0.03]} size={[0.3, 0.17, 0.3]} color="#2e2f2e" />
    <Block position={[0, -0.73, 0.04]} size={[0.96, 0.07, 0.57]} color="#353634" />
    <Plaque position={[-0.29, -0.53, 0.254]} map={title} size={[0.58, 0.12]} />
    <mesh position={[0.65, -0.47, 0.26]} rotation={[Math.PI / 2, 0, 0]}><cylinderGeometry args={[0.025, 0.025, 0.015, 12]} /><meshStandardMaterial color="#b2b4ab" emissive="#a8aba2" emissiveIntensity={0.6} /></mesh>
    {[0, 1, 2, 3, 4].map((i) => <Block key={i} position={[0.32 + i * 0.046, -0.53, 0.26]} size={[0.025, 0.025, 0.015]} color="#191b1a" />)}
    {[0, 1, 2, 3, 4, 5].map((i) => <Block key={i} position={[0.846, -0.25 + i * 0.08, -0.2]} size={[0.009, 0.025, 0.32]} color="#181918" />)}
  </group>;
}

function DeskFan({ active }: { active: boolean }) {
  const blades = useRef<Group>(null);
  useFrame((_, dt) => { if (active && blades.current) blades.current.rotation.z -= Math.min(dt, 0.1) * 0.65; });
  return <group position={[-1.38, 1.32, 0.1]} rotation={[0, 0.2, -0.03]}>
    <Block position={[0, -0.46, 0]} size={[0.47, 0.065, 0.35]} color="#323433" />
    <Block position={[0, -0.25, -0.07]} size={[0.075, 0.4, 0.08]} color="#343735" />
    <mesh position={[0, 0, -0.06]} rotation={[Math.PI / 2, 0, 0]}><cylinderGeometry args={[0.1, 0.1, 0.18, 12]} /><meshStandardMaterial color="#464846" roughness={1} /></mesh>
    <group ref={blades}>{[0, 1, 2].map((i) => <group key={i} rotation={[0, 0, i * Math.PI * 2 / 3]}><mesh position={[0, 0.13, 0]} rotation={[0, 0.15, 0.3]} scale={[0.09, 0.18, 0.017]}><sphereGeometry args={[1, 12, 8]} /><meshStandardMaterial color="#5e605e" roughness={1} /></mesh></group>)}</group>
    {[0.11, 0.21, 0.3].map((r) => <mesh key={r} position={[0, 0, 0.065]}><torusGeometry args={[r, 0.006, 5, 48]} /><meshStandardMaterial color="#5c5d5b" metalness={0.5} roughness={0.8} /></mesh>)}
    {Array.from({ length: 12 }, (_, i) => <Block key={i} position={[0, 0, 0.065]} size={[0.006, 0.6, 0.006]} rotation={[0, 0, i * Math.PI / 12]} color="#50524f" />)}
    <mesh position={[0, 0, 0.08]}><circleGeometry args={[0.055, 16]} /><meshStandardMaterial color="#898985" /></mesh>
  </group>;
}

function Door({ open, valid, texture, sign, onFocus, immediate, onHover }: { open: boolean; valid: boolean; texture: CanvasTexture; sign: CanvasTexture; onFocus: () => void; immediate: boolean; onHover: (hovered: boolean) => void }) {
  const hinge = useRef<Group>(null);
  useFrame((_, delta) => {
    if (hinge.current) hinge.current.rotation.y = MathUtils.lerp(hinge.current.rotation.y, open ? -1.15 : 0, immediate ? 1 : 1 - Math.exp(-delta * 3));
  });
  return <group position={[-3.22, 0, -0.8]} rotation={[0, Math.PI / 2, 0]} onPointerOver={(event) => { event.stopPropagation(); onHover(true); }} onPointerOut={() => onHover(false)} onClick={(event) => { if (event.delta < 5) { event.stopPropagation(); onFocus(); } }}>
    <Block position={[-0.84, 1.3, 0]} size={[0.15, 2.65, 0.21]} color="#343635" map={texture} />
    <Block position={[0.84, 1.3, 0]} size={[0.15, 2.65, 0.21]} color="#343635" map={texture} />
    <Block position={[0, 2.6, 0]} size={[1.82, 0.16, 0.21]} color="#343635" map={texture} />
    <group ref={hinge} position={[-0.73, 0, 0]}>
      <Block position={[0.73, 1.27, 0]} size={[1.45, 2.48, 0.1]} color="#bbbdba" map={texture} />
      <Block position={[0.73, 1.78, 0.06]} size={[0.69, 0.43, 0.025]} color="#191a1a" />
      {[0, 1, 2, 3].map((i) => <Block key={i} position={[0.45 + i * 0.19, 1.78, 0.085]} size={[0.014, 0.43, 0.014]} color="#515351" />)}
      <Plaque position={[0.73, 1.2, 0.062]} size={[0.94, 0.34]} map={sign} />
      <Block position={[1.23, 0.9, 0.1]} size={[0.09, 0.27, 0.06]} color="#656564" />
      <Block position={[1.15, 0.98, 0.15]} size={[0.25, 0.045, 0.05]} color="#898986" metal={0.65} />
      <Block position={[1.4, 2.29, 0.1]} size={[0.06, 0.2, 0.065]} color="#8a8a86" />
      {[0.2, 0.75, 1.3].map((x) => <Block key={x} position={[x, 0.3, 0.06]} size={[0.07, 0.42, 0.007]} color="#3a3b3a" />)}
    </group>
    <Block position={[0.88, 2.29, 0.13]} size={[0.095, 0.25, 0.11]} color="#a0a09d" />
    <mesh position={[0.88, 2.32, 0.19]}><circleGeometry args={[0.019, 10]} /><meshBasicMaterial color={valid ? open ? '#f07850' : '#b6d78b' : '#90948c'} /></mesh>
    <Cable points={[[0.89, 2.42, 0.13], [0.99, 2.7, 0.13], [0.99, 3.05, 0.13], [2, 3.05, 0.13]]} color="#282a29" width={3} />
  </group>;
}

function AlarmPanel({ level, plate, onFocus, onHover }: { level: AlarmLevel; plate: CanvasTexture; onFocus: () => void; onHover: (hovered: boolean) => void }) {
  const glow = useRef<PointLight>(null);
  useFrame(() => { if (glow.current) glow.current.intensity = level === 'critical' ? 3 : 0; });
  return <group position={[1.75, 1.95, -3.49]} onPointerOver={(event) => { event.stopPropagation(); onHover(true); }} onPointerOut={() => onHover(false)} onClick={(event) => { if (event.delta < 5) { event.stopPropagation(); onFocus(); } }}>
    <Block size={[1.2, 0.92, 0.14]} color="#3f403f" />
    <Plaque position={[0, 0.31, 0.081]} map={plate} size={[1.04, 0.18]} />
    {(['normal', 'warning', 'critical'] as AlarmLevel[]).map((item, i) => <group position={[-0.33 + i * 0.33, 0.035, 0.13]} key={item}>
      <mesh rotation={[Math.PI / 2, 0, 0]}><cylinderGeometry args={[0.105, 0.105, 0.06, 24]} /><meshStandardMaterial color="#1b1d1c" metalness={0.5} roughness={0.8} /></mesh>
      <mesh position={[0, 0, 0.04]}><sphereGeometry args={[0.078, 20, 14]} /><meshStandardMaterial color={alarmColors[item]} emissive={alarmColors[item]} emissiveIntensity={level === item ? 2.5 : 0.015} roughness={0.4} transparent opacity={level === item ? 1 : 0.3} /></mesh>
    </group>)}
    {Array.from({ length: 6 }, (_, i) => <Block key={i} position={[-0.17 + i * 0.068, -0.28, 0.079]} size={[0.021, 0.13, 0.01]} color="#171918" />)}
    <pointLight ref={glow} position={[0, 0, 0.4]} color="#eb4c2a" intensity={0} distance={8} decay={2} />
  </group>;
}

function Dust({ active }: { active: boolean }) {
  const ref = useRef<Group>(null);
  const positions = useMemo(() => {
    const points = new Float32Array(140 * 3);
    for (let i = 0; i < 140; i++) { points[i * 3] = Math.sin(i * 74.13) * 3; points[i * 3 + 1] = 0.2 + (i % 30) / 10; points[i * 3 + 2] = Math.cos(i * 22.53) * 3; }
    return points;
  }, []);
  useFrame((_, delta) => { if (active && ref.current) ref.current.rotation.y += Math.min(delta, 0.1) * 0.008; });
  return <group ref={ref}><points><bufferGeometry><bufferAttribute attach="attributes-position" args={[positions, 3]} /></bufferGeometry><pointsMaterial color="#bdbdb9" size={0.009} transparent opacity={0.25} depthWrite={false} /></points></group>;
}

export default function RoomScene({ state, feed, look, atmosphere, lowQuality, onInteract, onHover, onSettled }: SceneProps) {
  const textures = useMemo(() => ({
    wall: surfaceTexture('wall'), floor: surfaceTexture('floor'), rust: surfaceTexture('rust'), wood: surfaceTexture('wood'),
    station: labelTexture('SONGJAI', 'SECURITY OPERATIONS / STATION 01'),
    door: labelTexture('AUTHORIZED', 'PERSONNEL ONLY'),
    caution: labelTexture('DO NOT LEAVE', 'YOUR POST UNATTENDED', true),
    notice: labelTexture('NIGHT SHIFT', 'REPORT ALL UNUSUAL ACTIVITY', true),
    alarm: labelTexture('LOCAL ALARM', 'NORMAL     WARNING     CRITICAL'),
    radarTitle: labelTexture('SJ-01', state.device ? 'RADAR' : 'RADAR / SIMULATION'), terminalTitle: labelTexture('ARCHIVE', state.device ? 'ALERT HISTORY' : 'SESSION MEMORY'),
    exit: labelTexture('EXIT', 'WEST ACCESS'),
    radar: createScreenTexture(), terminal: createScreenTexture(),
  }), [state.device]);
  useEffect(() => () => Object.values(textures).forEach((map) => map.dispose()), [textures]);
  useEffect(() => {
    const seconds = state.telemetry.uptimeMs / 1000;
    drawScreen(textures.radar, 'radar', state, feed, seconds);
    drawScreen(textures.terminal, 'terminal', state, feed, seconds);
  }, [state, feed, textures]);
  const valid = feed === 'online'; const level = valid ? state.telemetry.alarm : 'unknown';
  const background = useMemo(() => new Color('#131313'), []);
  return <>
    <color attach="background" args={[background]} /><fog attach="fog" args={['#161716', 5, 15]} />
    <HeadCamera look={look} immediate={!atmosphere} onSettled={onSettled} />
    <ambientLight intensity={0.7} color="#b8b8b5" />
    <hemisphereLight args={['#bec0bc', '#343432', 0.9]} />
    <spotLight position={[-0.7, 2.96, 0]} target-position={[0, 0, 0]} angle={1.05} penumbra={0.7} intensity={38} color="#bebfbb" castShadow={!lowQuality} shadow-mapSize={[1024, 1024]} shadow-bias={-0.001} />
    <pointLight position={[0.4, 1.85, 1.1]} color="#c0bdb7" intensity={1.5} distance={4} decay={2} />
    <pointLight position={[0, 1.35, 0.6]} color="#80bb86" intensity={0.45} distance={3.5} decay={2} />
    <pointLight position={[-2.5, 1.7, -0.5]} color="#a6a8a3" intensity={2.5} distance={5} decay={2} />
    <pointLight position={[1.9, 1.6, -0.1]} color="#878c88" intensity={0.8} distance={3} />
    <pointLight position={[-5, 1.9, -0.8]} color="#534946" intensity={1} distance={5} />
    {/* Worn plaster, a checkerboard floor, and a left-wall door opening. */}
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.015, 0.2]} receiveShadow><planeGeometry args={[6.6, 8]} /><meshStandardMaterial map={textures.floor} roughness={0.92} metalness={0.08} /></mesh>
    <mesh position={[0, 1.65, -3.7]} receiveShadow><planeGeometry args={[6.6, 3.3]} /><meshStandardMaterial map={textures.wall} roughness={1} /></mesh>
    <mesh position={[3.3, 1.65, 0.2]} rotation={[0, -Math.PI / 2, 0]} receiveShadow><planeGeometry args={[8, 3.3]} /><meshStandardMaterial map={textures.wall} roughness={1} /></mesh>
    <mesh position={[-3.3, 1.65, -2.65]} rotation={[0, Math.PI / 2, 0]} receiveShadow><planeGeometry args={[2.1, 3.3]} /><meshStandardMaterial map={textures.wall} roughness={1} /></mesh>
    <mesh position={[-3.3, 1.65, 2.1]} rotation={[0, Math.PI / 2, 0]} receiveShadow><planeGeometry args={[4.4, 3.3]} /><meshStandardMaterial map={textures.wall} roughness={1} /></mesh>
    <mesh position={[-3.3, 2.99, -0.8]} rotation={[0, Math.PI / 2, 0]}><planeGeometry args={[1.6, 0.62]} /><meshStandardMaterial map={textures.wall} /></mesh>
    <mesh rotation={[Math.PI / 2, 0, 0]} position={[0, 3.3, 0.2]}><planeGeometry args={[6.6, 8]} /><meshStandardMaterial color="#333534" roughness={1} /></mesh>
    <Block position={[0, 0.11, -3.65]} size={[6.6, 0.22, 0.09]} color="#323533" />
    <Block position={[3.25, 0.11, 0]} size={[0.09, 0.22, 8]} color="#323533" />
    <Block position={[-3.6, 1.3, -0.8]} size={[0.1, 2.7, 1.6]} color="#0b0c0b" />
    <Door open={state.telemetry.door !== 'closed'} valid={valid && state.telemetry.door !== 'unknown'} texture={textures.rust} sign={textures.door} onFocus={() => onInteract('door')} onHover={(hover) => onHover(hover ? 'door' : null)} immediate={!atmosphere} />
    <Plaque position={[-3.13, 2.85, -0.8]} rotation={[0, Math.PI / 2, 0]} map={textures.exit} size={[0.73, 0.25]} />
    {/* Observation window: darkness, a wire grille, and a blind corridor. */}
    <Block position={[-0.35, 1.78, -3.59]} size={[2.8, 1.28, 0.16]} color="#232524" />
    <Block position={[-0.35, 1.78, -3.49]} size={[2.56, 1.05, 0.035]} color="#0a0a0a" />
    {Array.from({ length: 12 }, (_, i) => <Block key={i} position={[-1.55 + i * 0.22, 1.78, -3.45]} size={[0.013, 1.05, 0.015]} color="#3d3f3d" />)}
    {[1.37, 1.58, 1.79, 2, 2.2].map((y) => <Block key={y} position={[-0.35, y, -3.43]} size={[2.57, 0.013, 0.018]} color="#3f403f" />)}
    <Plaque position={[-0.35, 2.72, -3.58]} map={textures.station} size={[2.5, 0.55]} />
    <AlarmPanel level={level} plate={textures.alarm} onFocus={() => onInteract('alarm')} onHover={(hover) => onHover(hover ? 'alarm' : null)} />
    <Cable points={[[1.75, 2.45, -3.4], [1.75, 3.03, -3.4], [3.05, 3.03, -3.4], [3.05, 0.1, -3.4]]} width={5} color="#50514f" />
    {/* Desk and instrument cluster. */}
    <Block position={[0, 0.79, 0.0]} size={[4.2, 0.16, 1.9]} map={textures.wood} color="#848380" />
    <Block position={[0, 0.73, 0.91]} size={[4.23, 0.16, 0.055]} color="#646563" metal={0.6} />
    {[-1.9, 1.9].map((x) => <Block key={x} position={[x, 0.4, -0.08]} size={[0.13, 0.8, 1.6]} color="#3d3e3d" map={textures.rust} />)}
    <Block position={[-1.56, 0.44, 0.1]} size={[0.59, 0.56, 1.2]} color="#464746" />
    {[0.27, 0.49, 0.69].map((y) => <Block key={y} position={[-1.56, y, 0.73]} size={[0.18, 0.025, 0.04]} color="#878785" metal={0.6} />)}
    <Monitor position={[-0.2, 1.39, 0.08]} rotation={[-0.12, 0.04, 0]} size={0.72} screen={textures.radar} title={textures.radarTitle} onClick={() => onInteract('radar')} onHover={(hover) => onHover(hover ? 'radar' : null)} />
    <Monitor position={[1.45, 1.34, -0.25]} rotation={[-0.03, -0.38, 0.025]} size={0.64} screen={textures.terminal} title={textures.terminalTitle} onClick={() => onInteract('terminal')} onHover={(hover) => onHover(hover ? 'terminal' : null)} />
    <DeskFan active={atmosphere} />
    {/* Keyboard, paperwork, a dead telephone and an old mug. */}
    <group position={[-0.12, 0.9, 0.63]} rotation={[0, -0.035, 0]}><Block size={[1.16, 0.055, 0.37]} color="#5a5b59" />{Array.from({ length: 4 }, (_, row) => Array.from({ length: 14 }, (_, column) => <Block key={`${row}-${column}`} position={[-0.52 + column * 0.079, 0.033, -0.13 + row * 0.077]} size={[0.062, 0.017, 0.055]} color={(row + column) % 5 ? '#767674' : '#5a5a58'} />))}</group>
    <group position={[-1.05, 0.89, 0.64]} rotation={[-Math.PI / 2, 0, -0.2]}><Plaque position={[0, 0, 0.006]} map={textures.notice} size={[0.5, 0.34]} /></group>
    <group position={[1.4, 0.9, 0.64]} rotation={[0, -0.2, 0]}><Block size={[0.45, 0.13, 0.34]} color="#242625" /><Block position={[0, 0.12, -0.07]} size={[0.47, 0.1, 0.12]} color="#333533" />{[0, 1, 2].map((i) => <Block key={i} position={[-0.12 + i * 0.1, 0.08, 0.06]} size={[0.05, 0.018, 0.05]} color="#757673" />)}</group>
    <group position={[-0.88, 0.98, 0.1]}><mesh><cylinderGeometry args={[0.08, 0.067, 0.19, 20]} /><meshStandardMaterial color="#959592" roughness={1} /></mesh><mesh position={[0, 0.097, 0]} rotation={[-Math.PI / 2, 0, 0]}><circleGeometry args={[0.07, 20]} /><meshStandardMaterial color="#1a1b1a" /></mesh><mesh position={[0.09, 0, 0]} rotation={[0, Math.PI / 2, 0]}><torusGeometry args={[0.05, 0.014, 6, 16]} /><meshStandardMaterial color="#959592" /></mesh></group>
    <Cable points={[[-0.2, 0.9, -0.5], [-0.2, 0.55, -1.1], [0.6, 0.15, -1.2], [1.5, 0.1, -2.1], [2.4, 0.1, -3.5]]} width={3} />
    <Cable points={[[1.1, 0.89, 0.6], [0.9, 0.8, 0.9], [1, 0.4, 1], [1.3, 0.35, 1], [1.45, 0.8, 0.85]]} width={2} />
    {/* A cork noticeboard, rusted services, and shelving frame the room. */}
    <Block position={[3.16, 1.82, -1.45]} size={[0.14, 1.5, 1.85]} color="#313331" />
    <Block position={[3.07, 1.82, -1.45]} size={[0.03, 1.35, 1.7]} color="#504f4d" />
    <Plaque position={[3.04, 1.88, -1.2]} rotation={[0, -Math.PI / 2, -0.04]} map={textures.caution} size={[0.7, 0.9]} />
    <Plaque position={[3.03, 1.7, -1.95]} rotation={[0, -Math.PI / 2, 0.08]} map={textures.notice} size={[0.56, 0.75]} />
    <Block position={[-2.4, 2.8, -3.56]} size={[0.85, 0.35, 0.14]} color="#3a3c3a" />
    {Array.from({ length: 7 }, (_, i) => <Block key={i} position={[-2.75 + i * 0.11, 2.8, -3.46]} size={[0.04, 0.25, 0.035]} color="#171918" />)}
    <Block position={[-2.5, 0.6, -3.2]} size={[0.5, 1.2, 0.6]} color="#474947" map={textures.rust} />
    <Plaque position={[-2.5, 0.9, -2.89]} map={textures.caution} size={[0.36, 0.19]} />
    <Block position={[-0.7, 3.15, -0.3]} size={[1.9, 0.14, 0.38]} color="#2b2d2c" />
    <mesh position={[-0.7, 3.06, -0.3]} rotation={[Math.PI / 2, 0, 0]}><planeGeometry args={[1.55, 0.18]} /><meshBasicMaterial color="#d4d5d0" /></mesh>
    {[-2.2, 2.2].map((x) => <Block key={x} position={[x, 3.19, 0.1]} size={[0.055, 0.04, 7.7]} color="#262827" />)}
    <Cable points={[[-2.2, 3.1, -2.5], [-1.9, 2.8, -2.4], [-1.6, 2.5, -2.4], [-1.3, 2.68, -2.4], [-1.1, 3.1, -2.4]]} width={2} />
    <Cable points={[[2.2, 3.1, -2], [2.1, 2.7, -1.8], [2.2, 2.48, -1.5]]} width={2} />
    <Dust active={atmosphere && !lowQuality} />
  </>;
}
