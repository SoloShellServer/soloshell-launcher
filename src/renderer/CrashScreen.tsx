import { Component, type ErrorInfo, type ReactNode } from 'react';
import { ClipboardCopy, RotateCw, TriangleAlert } from 'lucide-react';
import log from 'electron-log/renderer';

type State = { report?: { headline: string; trace: string } };

/**
 * When a part of the window throws while it renders: instead of a white page, what broke, a way
 * to copy it for a bug report, and a reload. The crash also goes into the launcher's log.
 */
export default class CrashScreen extends Component<{ children: ReactNode }, State> {
	state: State = {};

	componentDidCatch(error: Error, info: ErrorInfo) {
		log.error('The window crashed:', error, info.componentStack);
		this.setState({
			report: {
				headline: `${error.name}: ${error.message || 'no message'}`,
				trace: (info.componentStack ?? '').trim()
			}
		});
	}

	render() {
		const { report } = this.state;
		if (!report) return this.props.children;
		return (
			<div className="flex h-screen flex-col border border-line bg-bg p-3">
				<div className="ss-surface flex min-h-0 grow flex-col gap-3">
					<p className="flex items-center gap-2 font-display text-[22px] font-extrabold text-progress">
						<TriangleAlert size={24} />
						The launcher hit an error
					</p>
					<p className="break-words">{report.headline}</p>
					<pre className="s1 min-h-0 grow overflow-auto whitespace-pre-wrap rounded-[10px] bg-bgDeep p-2 font-mono text-muted">
						{report.trace}
					</pre>
					<div className="flex justify-end gap-2">
						<button
							type="button"
							className="ss-btn ss-btn-quiet"
							onClick={() =>
								void navigator.clipboard.writeText(`${report.headline}\n${report.trace}`)
							}
						>
							<ClipboardCopy size={15} />
							Copy the error
						</button>
						<button
							type="button"
							className="ss-btn ss-btn-primary"
							onClick={() => window.location.reload()}
						>
							<RotateCw size={15} />
							Reload
						</button>
					</div>
				</div>
			</div>
		);
	}
}
