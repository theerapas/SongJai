import { useEffect, useLayoutEffect, useState } from 'react';
import { Canvas, useThree } from '@react-three/fiber';
import RoomScene from './RoomScene.tsx';
import type { ComponentProps } from 'react';

type Props = ComponentProps<typeof RoomScene> & { onReady: () => void; onUnavailable: () => void };

function ContextWatch({ onUnavailable }: { onUnavailable: () => void }) {
  const gl = useThree((state) => state.gl);
  useLayoutEffect(() => {
    const canvas = gl.domElement;
    const lost = () => { if (canvas.isConnected) onUnavailable(); };
    canvas.addEventListener('webglcontextlost', lost);
    return () => canvas.removeEventListener('webglcontextlost', lost);
  }, [gl, onUnavailable]);
  return null;
}

export default function RoomCanvas({ onReady, onUnavailable, ...props }: Props) {
  const [visible, setVisible] = useState(document.visibilityState !== 'hidden');
  useEffect(() => {
    const update = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  return <Canvas
    camera={{ position: [0, 1.85, 2.5], fov: 68, near: 0.06, far: 25 }}
    shadows={!props.lowQuality} dpr={props.lowQuality ? 1 : [1, 1.5]}
    frameloop={visible ? 'always' : 'never'}
    gl={{ antialias: !props.lowQuality, alpha: false, powerPreference: 'high-performance' }}
    onCreated={({ gl }) => {
      gl.setClearColor('#111112');
      onReady();
    }}
    fallback={<span aria-hidden="true">Canvas is required for the 3D room.</span>}
  ><ContextWatch onUnavailable={onUnavailable} /><RoomScene {...props} /></Canvas>;
}
