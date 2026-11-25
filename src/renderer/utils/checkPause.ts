/**
 * A code check takes at least half a second to a second, however fast the server responds, like on
 * the website (website/src/auth/otp.ts): the spinner is seen, and a wrong code does not bounce back
 * at once. Waits when the request fails too.
 */
export async function withCheckPause<T>(work: Promise<T>): Promise<T> {
	const pause = new Promise(done => setTimeout(done, 500 + Math.random() * 500));
	try {
		return await work;
	} finally {
		await pause;
	}
}
