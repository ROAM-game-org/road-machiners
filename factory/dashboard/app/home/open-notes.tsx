export function OpenNotes() {
  return <section id="open-notes" className="home-notes">
    <h2>Opening an installer</h2>
    <p>The installers are not signed yet, so each system asks first.</p>
    <p><span className="home-os">On a Mac,</span>{' '}try to open it, then click Open Anyway under Privacy and Security in System Settings.</p>
    <p><span className="home-os">On Windows,</span>{' '}click More info, then Run anyway.</p>
  </section>;
}
