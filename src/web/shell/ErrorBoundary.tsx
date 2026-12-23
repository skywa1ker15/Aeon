import { Component } from 'react'
import type { ReactNode } from 'react'
import { Button } from '../ui/kit.tsx'

/** Keeps a failure inside its region. Changing `resetKey` tries again. */
export class ErrorBoundary extends Component<{ region: string; resetKey?: unknown; children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null }
  static getDerivedStateFromError(error: unknown): { error: Error } { return { error: error instanceof Error ? error : new Error(String(error)) } }
  override componentDidUpdate(prev: { resetKey?: unknown }): void {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null })
  }
  override render(): ReactNode {
    const { error } = this.state
    if (!error) return this.props.children
    // A page part that failed to download stays failed until the page is loaded again.
    const missing = /import|module|chunk/i.test(error.message)
    return (
      <div className="sh-fault" role="alert">
        <p>{this.props.region} {missing ? 'could not be downloaded.' : 'stopped working.'}</p>
        <p className="sh-fault-why">{error.message}</p>
        {missing ? <Button onClick={() => location.reload()}>Reload the page</Button> : <Button onClick={() => this.setState({ error: null })}>Try again</Button>}
      </div>
    )
  }
}
