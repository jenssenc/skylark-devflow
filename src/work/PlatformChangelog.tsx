import { PLATFORM_NAME, PLATFORM_RELEASES, PLATFORM_VERSION } from './changelogData'

export function PlatformChangelog() {
  return <section className="panel">
    <div className="df-ac-head">
      <h3>更新记录</h3>
      <span className="pill gray">v{PLATFORM_VERSION}</span>
      <span className="grow" />
      <small>{PLATFORM_NAME}</small>
    </div>
    <div className="df-ac-pad df-cl-releases">
      {PLATFORM_RELEASES.map((release, idx) => <article key={release.version} className="df-cl-release">
        <div className="df-cl-release-head">
          <h4>v{release.version}</h4>
          {idx === 0 && release.version === PLATFORM_VERSION && <span className="pill blue">当前版本</span>}
          <span className="grow" />
          <time className="df-cl-date">{release.date}</time>
        </div>
        <ul className="df-cl-notes">
          {release.notes.map(note => <li key={note}>{note}</li>)}
        </ul>
      </article>)}
    </div>
  </section>
}
