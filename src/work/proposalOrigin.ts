type Origin = {id:string,source?:string}
export type ReleasedRequirement = Origin & {mergedFrom?:Origin[]}

// Match both parts of the original adoption against the immutable release.
// A later merge or an unrelated entry in the current project cannot qualify.
export function releasedOrigin(release:{requirements?:string[],details?:ReleasedRequirement[]}, req:string|undefined, proposal:string) {
  if (!req || !proposal) return false
  const matches = (row:Origin) => row.id === req && row.source === proposal
  return !!release.details?.some(item => release.requirements?.includes(item.id) &&
    (matches(item) || item.mergedFrom?.some(matches)))
}
