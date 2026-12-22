import {StrictMode} from 'react'
import {createRoot} from 'react-dom/client'
import {ClientProvider} from './client'
import '../docs/UXD-前端设计与工作体验/设计稿/设计源文件/页面规范.css'
import {App} from './App.tsx'

createRoot(document.getElementById('app')!).render(<StrictMode><ClientProvider><App/></ClientProvider></StrictMode>)
