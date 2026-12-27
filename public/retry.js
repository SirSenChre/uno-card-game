// Ponawianie po odmowie z powodu zbyt wielu żądań.

const FIRST_DELAY_MS = 2000;
const MAX_DELAY_MS = 15_000;

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * Powtarza action() z rosnącym odstępem, dopóki serwer odpowiada
 * too_many_requests. Inny błąd albo koniec isCurrent() przerywa próby.
 */
export async function retryWhenLimited(action, isCurrent, wait = sleep) {
  for (let delay = FIRST_DELAY_MS; ; delay = Math.min(delay * 2, MAX_DELAY_MS)) {
    try {
      return await action();
    } catch (error) {
      if (error.code !== 'too_many_requests') throw error;
      await wait(delay);
      if (!isCurrent()) throw error;
    }
  }
}
