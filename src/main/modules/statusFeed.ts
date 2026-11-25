import { observable } from '@trpc/server/observable';

/**
 * A state the window shows live. Each main-process module with such a state (updater, addons,
 * packs, account, the launcher's own update) extends this; the renderer follows it through a
 * tRPC subscription. Assigning `status` reaches every open subscription, and a new subscription
 * gets the current state first.
 */
export default abstract class StatusFeed<T> {
	readonly #listeners = new Set<(value: T) => void>();

	/** The current state. Not #private: the updater tests put a state in directly. */
	protected current: T;

	constructor(initial: T) {
		this.current = initial;
	}

	get status(): T {
		return this.current;
	}

	protected set status(next: T) {
		this.current = next;
		this.changed();
	}

	/** Sends the current state to every subscription; subclasses add their own reaction. */
	protected changed() {
		for (const listener of this.#listeners) listener(this.current);
	}

	observe() {
		return observable<T>(emit => {
			const listener = (value: T) => emit.next(value);
			listener(this.current);
			this.#listeners.add(listener);
			return () => {
				this.#listeners.delete(listener);
			};
		});
	}

	/** A reloaded page subscribes anew: the subscriptions of the page before are dropped. */
	dropSubscribers() {
		this.#listeners.clear();
	}
}
