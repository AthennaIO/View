/**
 * @athenna/view
 *
 * (c) João Lenon <lenon@athenna.io>
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { Exception } from '@athenna/common'

/**
 * - `syntax`: the template cannot be read.
 * - `forbidden`: it uses something that is not in the list of `renderSafe`.
 * - `limit`: it is too long, runs for too long or writes too much.
 * - `value`: the template is fine, the data lacks a value that it reads.
 */
export type SafeTemplateReason = 'syntax' | 'forbidden' | 'limit' | 'value'

export class SafeTemplateException extends Exception {
  /**
   * Why the template was not rendered.
   */
  public reason: SafeTemplateReason

  /**
   * The line of the template with the problem, starting from 1.
   */
  public line: number

  /**
   * What was not accepted, as `@eval`, `repeat()` or `constructor`.
   */
  public subject: string | null

  public constructor(
    reason: SafeTemplateReason,
    message: string,
    line: number,
    subject: string | null = null
  ) {
    super({
      status: 422,
      code: 'E_SAFE_TEMPLATE',
      message: `${message} (line ${line})`,
      help: 'This exception is thrown when a template rendered by "View.renderSafe()" uses something that is not in its list. Read the documentation of the method to see everything that is accepted.'
    })

    this.reason = reason
    this.line = line
    this.subject = subject
  }
}
