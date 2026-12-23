import { createRoot } from 'react-dom/client'
import '@fontsource-variable/instrument-sans/index.css'
import './ui/tokens.css'
import './app.css'
import { App } from './App.tsx'

createRoot(document.getElementById('root')!).render(<App />)
