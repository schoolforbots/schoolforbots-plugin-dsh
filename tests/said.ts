import { stepOf, type StepReply } from '../src/core/turn.js'

/** 这一步她说了什么（学校会话的一步还带着"有没有送进会话"，这里只看话）。 */
export const said = async (r: Promise<StepReply> | StepReply): Promise<string | null> => stepOf(await r).text
