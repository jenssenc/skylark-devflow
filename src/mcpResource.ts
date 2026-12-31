// The whole public resource, including a deployment prefix, identifies an
// MCP audience. Do not silently rewrite path segments, redirects or aliases.
export function remoteMcpResource(value:string){
  if(value.length>512||!/^https:\/\/[^/?#@\\\s]+\/(?:[A-Za-z0-9_-]+\/)*mcp$/i.test(value))return
  try{
    const url=new URL(value)
    if(url.protocol==='https:'&&url.pathname.endsWith('/mcp')&&!url.username&&!url.password&&url.href.length<=512)return url.href
  }catch{ /* no usable address */ }
}
