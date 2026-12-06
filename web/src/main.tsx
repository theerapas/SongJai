import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import Experience from './Experience.tsx';
import '@fontsource/barlow-condensed/latin-400.css';
import '@fontsource/barlow-condensed/latin-600.css';
import '@fontsource/special-elite/latin-400.css';
import './styles.css';

createRoot(document.getElementById('root')!).render(<StrictMode><Experience /></StrictMode>);
