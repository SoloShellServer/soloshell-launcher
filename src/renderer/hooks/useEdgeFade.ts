import { useLayoutEffect, useRef } from 'react';

/** How far the fade at a scrolling edge reaches. */
const FADE_PX = 64;

const fadeFor = (el: HTMLElement) => {
	const hiddenAbove = el.scrollTop > 0;
	const hiddenBelow = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
	if (!hiddenAbove && !hiddenBelow) return '';
	const top = hiddenAbove ? `transparent 0, #000 ${FADE_PX}px` : '#000 0';
	const bottom = hiddenBelow ? `#000 calc(100% - ${FADE_PX}px), transparent 100%` : '#000 100%';
	return `linear-gradient(to bottom, ${top}, ${bottom})`;
};

/**
 * A scrolling list fades out at an edge where more of it is hidden, so it reads as "there is
 * more". Put the returned ref on the element that scrolls.
 */
const useEdgeFade = <T extends HTMLElement>() => {
	const ref = useRef<T>(null);
	useLayoutEffect(() => {
		const el = ref.current;
		if (!el) return;
		let last: string | undefined;
		const update = () => {
			const mask = fadeFor(el);
			if (mask === last) return;
			last = mask;
			el.style.setProperty('-webkit-mask-image', mask || null);
		};
		update();
		// content that arrives or grows changes what is hidden as much as scrolling does
		const resized = new ResizeObserver(update);
		resized.observe(el);
		const changed = new MutationObserver(update);
		changed.observe(el, { childList: true, subtree: true });
		el.addEventListener('scroll', update, { passive: true });
		return () => {
			resized.disconnect();
			changed.disconnect();
			el.removeEventListener('scroll', update);
		};
	}, []);
	return ref;
};

export default useEdgeFade;
