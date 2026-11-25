import { RefreshCw } from 'lucide-react';
import Markdown, { type Components } from 'react-markdown';

import { api } from '~renderer/api';
import useEdgeFade from '~renderer/hooks/useEdgeFade';
import LinkButton from '~renderer/ui/LinkButton';
import Spinner from '~renderer/ui/Spinner';

const longDate = (iso: string) =>
	new Date(`${iso}T12:00:00`).toLocaleDateString('en-GB', {
		day: 'numeric',
		month: 'long',
		year: 'numeric'
	});

const Centred = ({ children }: { children: React.ReactNode }) => (
	<div className="flex grow flex-col items-center justify-center gap-2">{children}</div>
);

/**
 * The news from the backend (website/server/launcher/news.ts), written in markdown.
 * react-markdown ignores raw HTML, so a post can never run script here; links open in the
 * browser, images are left out.
 */
const NewsTab = () => {
	const news = api.news.list.useQuery();
	const openLink = api.app.openLink.useMutation();
	const scroller = useEdgeFade<HTMLDivElement>();

	const markdown: Components = {
		a: ({ href, children }) =>
			href && /^https?:\/\//i.test(href) ? (
				<button
					type="button"
					title={href}
					onClick={() => openLink.mutate(href)}
					className="inline cursor-pointer font-semibold text-link underline-offset-2 hover:underline [&_*]:cursor-pointer [&_*]:text-inherit"
				>
					{children}
				</button>
			) : (
				<span>{children}</span>
			),
		img: () => null,
		p: ({ children }) => <p className="text-muted">{children}</p>,
		li: ({ children }) => <li className="text-muted">{children}</li>,
		h1: ({ children }) => <p className="mt-2 font-semibold">{children}</p>,
		h2: ({ children }) => <p className="mt-2 font-semibold">{children}</p>,
		h3: ({ children }) => <p className="mt-2 font-semibold">{children}</p>,
		strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
		em: ({ children }) => <em className="italic text-inherit">{children}</em>,
		code: ({ children }) => (
			<code className="rounded bg-bgDeep px-1 font-mono text-[14px]">{children}</code>
		),
		ul: ({ children }) => <ul className="list-disc pl-3 marker:text-accent">{children}</ul>,
		ol: ({ children }) => <ol className="list-decimal pl-3 marker:text-accent">{children}</ol>
	};

	let body: React.ReactNode;
	if (news.isLoading)
		body = (
			<Centred>
				<Spinner className="text-muted" />
				<p className="text-muted">Loading news...</p>
			</Centred>
		);
	else if (news.isError)
		body = (
			<Centred>
				<p className="text-muted">Could not load the news.</p>
				<button type="button" className="ss-btn ss-btn-quiet text-accent" onClick={() => news.refetch()}>
					Try again
				</button>
			</Centred>
		);
	else if (!news.data?.length)
		body = (
			<Centred>
				<p className="text-muted">No news yet.</p>
			</Centred>
		);
	else
		body = (
			<div ref={scroller} className="-m-4 -mt-3 flex grow flex-col gap-4 overflow-y-auto p-4 pt-3">
				{news.data.map(post => (
					<article key={post.id} className="flex flex-col gap-1">
						<p className="s1 font-mono uppercase tracking-[0.08em] text-faint">{longDate(post.date)}</p>
						<p className="font-display text-[22px] font-extrabold leading-7">{post.title}</p>
						<div className="flex flex-col gap-2">
							<Markdown components={markdown}>{post.body}</Markdown>
						</div>
					</article>
				))}
			</div>
		);

	return (
		<div className="ss-surface flex min-h-0 grow flex-col gap-3">
			<div className="-my-2 flex items-center justify-between">
				<h4>News</h4>
				<LinkButton
					icon={RefreshCw}
					title="Reload news"
					size={16}
					busy={news.isFetching}
					onClick={() => news.refetch()}
					className="-mr-2 text-faint"
				/>
			</div>
			<hr className="-mx-4 border-line" />
			{body}
		</div>
	);
};

export default NewsTab;
