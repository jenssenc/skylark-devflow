import {StrictMode} from 'react'
import {createRoot} from 'react-dom/client'
import {ClientProvider} from './client'
import '@design-page.css'
import {App} from './App.tsx'

createRoot(document.getElementById('app')!).render(<StrictMode><ClientProvider><App/></ClientProvider></StrictMode>)
