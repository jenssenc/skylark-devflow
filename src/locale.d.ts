declare module '*app/locale' {
 export type AdminTranslate=(text:string, fields?: Record<string, string|number>)=>string;
 export const useLocale:()=>{locale:string};
}
