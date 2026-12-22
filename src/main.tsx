import {StrictMode} from 'react'
import {createRoot} from 'react-dom/client'
import {ClientProvider} from './client'
import '../docs/交付/通用设计/设计源文件/页面规范.css'
import {App} from './App.tsx'

createRoot(document.getElementById('app')!).render(<StrictMode><ClientProvider><App/></ClientProvider></StrictMode>)
