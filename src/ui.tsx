import React, { forwardRef } from 'react'
import { createRoot } from 'react-dom/client'
import htm from 'htm'
import '../vendor/zelo/packages/ui-arc/vendor/registry/foundation.css'
import '@admin/components/ui/arc-bridge.css'
import { applyArcThemeTokens } from '@admin/app/arcTokens'
import { applyAdminRadiusTokens, applyAdminTypographyTokens } from '@admin/app/designTokens'
import { applyMotionPreference } from '@admin/app/motionPreferences'
import { Input as ArcInput, type InputProps } from '@arc/input/input'
import { DateTimeField } from './DateTimeField'
import { Activity, AlarmClock, Archive, AtSign, Hash, Type, ArrowDown, ArrowDownToLine, ArrowDownUp, ArrowLeft, ArrowRight, ArrowUpRight, ArrowUpDown, BadgeCheck, Ban, Blocks, BookOpen, Bot, Boxes, Bug, CalendarCheck, CalendarClock, CalendarDays, Check, CheckCheck, ChevronDown, ChevronLeft, ChevronRight, ChevronsUpDown, CircleAlert, CircleArrowRight, CircleCheck, CircleCheckBig, CircleDashed, CircleDot, CircleHelp, CircleMinus, CirclePause, CirclePlay, CircleUser, CircleX, ClipboardCheck, ClipboardList, Clock, Clock3, CloudOff, Code2, Columns3, Copy, CornerDownRight, Database, Download, Ellipsis, EllipsisVertical, ExternalLink, Eye, EyeOff, File, FileCheck, FileCode, FilePlus2, FileText, Files, Film, Filter, Flag, Folder, FolderOpen, GitBranch, GitCommitHorizontal, GitMerge, GitPullRequest, HandHelping, Handshake, HardDriveDownload, History, Image, Inbox, KeyRound, Layers, Layers3, LayoutDashboard, LayoutGrid, LayoutList, List, ListChecks, ListFilter, ListTodo, Loader, LoaderCircle, LockKeyhole, LogOut, Maximize2, Menu, MessageCircle, MessageSquare, MessagesSquare, Minimize2, Monitor, Moon, MoreHorizontal, MousePointerClick, Network, Package, PackageCheck, PackagePlus, PanelLeft, PanelLeftClose, Paperclip, Pencil, PencilLine, Play, Plus, Radio, Receipt, RefreshCw, RotateCcw, Rocket, Save, ScanLine, Search, Send, Server, Settings, Settings2, ShieldAlert, ShieldCheck, ShieldX, SlidersHorizontal, Smartphone, Sparkles, SquareCheck, SquareKanban, SquarePen, Star, Sun, Table2, Tag, Tags, Target, TestTubeDiagonal, Timer, Trash2, TriangleAlert, Upload, User, UserCheck, UserPlus, UserRound, UserRoundCheck, Users, Workflow, Wrench, X, Zap, ZoomIn, ZoomOut, PanelRightOpen, Columns2, Maximize, Minimize, SquareDashedMousePointer, GitFork, ChartNoAxesColumn, Link2, BookMarked, FileSearch, Unplug, CircleEllipsis, ListTree, Scan } from 'lucide-react'
export const icons = { Activity, AlarmClock, Archive, AtSign, Hash, Type, ArrowDown, ArrowDownToLine, ArrowDownUp, ArrowLeft, ArrowRight, ArrowUpRight, ArrowUpDown, BadgeCheck, Ban, Blocks, BookOpen, Bot, Boxes, Bug, CalendarCheck, CalendarClock, CalendarDays, Check, CheckCheck, ChevronDown, ChevronLeft, ChevronRight, ChevronsUpDown, CircleAlert, CircleArrowRight, CircleCheck, CircleCheckBig, CircleDashed, CircleDot, CircleHelp, CircleMinus, CirclePause, CirclePlay, CircleUser, CircleX, ClipboardCheck, ClipboardList, Clock, Clock3, CloudOff, Code2, Columns3, Copy, CornerDownRight, Database, Download, Ellipsis, EllipsisVertical, ExternalLink, Eye, EyeOff, File, FileCheck, FileCode, FilePlus2, FileText, Files, Film, Filter, Flag, Folder, FolderOpen, GitBranch, GitCommitHorizontal, GitMerge, GitPullRequest, HandHelping, Handshake, HardDriveDownload, History, Image, Inbox, KeyRound, Layers, Layers3, LayoutDashboard, LayoutGrid, LayoutList, List, ListChecks, ListFilter, ListTodo, Loader, LoaderCircle, LockKeyhole, LogOut, Maximize2, Menu, MessageCircle, MessageSquare, MessagesSquare, Minimize2, Monitor, Moon, MoreHorizontal, MousePointerClick, Network, Package, PackageCheck, PackagePlus, PanelLeft, PanelLeftClose, Paperclip, Pencil, PencilLine, Play, Plus, Radio, Receipt, RefreshCw, RotateCcw, Rocket, Save, ScanLine, Search, Send, Server, Settings, Settings2, ShieldAlert, ShieldCheck, ShieldX, SlidersHorizontal, Smartphone, Sparkles, SquareCheck, SquareKanban, SquarePen, Star, Sun, Table2, Tag, Tags, Target, TestTubeDiagonal, Timer, Trash2, TriangleAlert, Upload, User, UserCheck, UserPlus, UserRound, UserRoundCheck, Users, Workflow, Wrench, X, Zap, ZoomIn, ZoomOut, PanelRightOpen, Columns2, Maximize, Minimize, SquareDashedMousePointer, GitFork, ChartNoAxesColumn, Link2, BookMarked, FileSearch, Unplug, CircleEllipsis, ListTree, Scan }
export const html = htm.bind(React.createElement)
export { React, createRoot }
export { t } from './app/locale'
export { KanbanBoard } from '@admin/components/kanban-board/KanbanBoard'
export { DataTableStatus } from '@admin/components/ui/data-table/DataTableStatus'
export { Button } from '@arc/button/button'
export { SearchField } from '@arc/search-field/search-field'
export { Select } from '@arc/select/select'
export { RoleFields, RolePicker, RoleScope } from './work/RolePicker'
export { DiscussionMenu } from './work/DiscussionMenu'
export { bases as projectRoleLabels } from './roles'
export { Calendar } from '@arc/calendar/calendar'
export { DatePicker } from '@arc/date-picker/date-picker'
export { TimePicker } from '@arc/time-picker/time-picker'
export { FileDropzone, formatFileSize, type FileDropzoneItem, type FileDropzoneProps, type FileDropzoneUpload } from '@arc/file-dropzone/file-dropzone'
export { DateTimeField }
export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(props, ref) {
  if (props.type === 'date' || props.type === 'datetime-local') {
    const { type, ...rest } = props
    return <DateTimeField {...rest} ref={ref} mode={type === 'date' ? 'date' : 'datetime'} />
  }
  return <ArcInput {...props} ref={ref} />
})
Input.displayName = 'Input'
export { Textarea } from '@arc/textarea/textarea'
export type { RichTextEditorHandle, RichTextEditorProps, RichTextValue } from '@arc/rich-text-editor/rich-text-editor'
export { Dialog, DialogContent } from '@arc/dialog/dialog'
export { default as Segmented } from '@arc/segmented-control/segmented-control'
export { Tabs, TabsList, TabsTrigger } from '@arc/tabs/tabs'
export { Checkbox } from '@arc/checkbox/checkbox'
export { Progress } from '@arc/progress/progress'
export { Avatar } from '@arc/avatar/avatar'
export { Alert } from '@arc/alert/alert'
export { default as Toast } from '@arc/toast/toast'
export function theme(dark:boolean) {
 const root = document.documentElement
 applyAdminRadiusTokens(root, undefined)
 applyAdminTypographyTokens(root)
 applyArcThemeTokens(root, dark)
 applyMotionPreference()
}
