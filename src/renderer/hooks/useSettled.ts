import { useEffect, useState } from 'react';

/** The value once it has not changed for `ms`: a field asks the server only when typing pauses. */
const useSettled = <T>(value: T, ms: number) => {
	const [settled, setSettled] = useState(value);
	useEffect(() => {
		const timer = window.setTimeout(() => setSettled(value), ms);
		return () => window.clearTimeout(timer);
	}, [value, ms]);
	return settled;
};

export default useSettled;
