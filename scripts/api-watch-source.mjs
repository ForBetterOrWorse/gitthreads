// Reads one public JSON file for the GitHub API watch. Every failure on the way (the request, the HTTP status, the JSON,
// the shape check) surfaces as a SourceError that names the URL, which is how a check becomes "unreadable".

export class SourceError extends Error {
  /**
   * @param {string} url
   * @param {string} reason
   */
  constructor(url, reason) {
    super(reason);
    this.name = 'SourceError';
    this.url = url;
  }
}

/**
 * @param {string} url
 * @param {(data: unknown) => void} assertShape Throws when the data is not shaped as the caller expects.
 * @returns {Promise<any>}
 */
export async function readSource(url, assertShape) {
  try {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Fetching ${url} returned HTTP ${response.status}.`);
    }
    const data = await response.json();
    assertShape(data);
    return data;
  } catch (error) {
    throw new SourceError(url, error instanceof Error ? error.message : String(error));
  }
}
