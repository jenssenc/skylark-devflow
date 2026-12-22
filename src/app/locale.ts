export type AdminTranslate = (text: string, fields?: Record<string,string|number>) => string;
export const useLocale = () => ({ locale: 'zh-CN' as string });
export const t: AdminTranslate = (s,fields={}) => Object.entries(fields).reduce((out,[key,value]) => out.replace('{'+key+'}',String(value)),s.replaceAll('工单','需求').replace('未派工','未指派'));
