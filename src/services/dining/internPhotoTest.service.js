/**
 * "Check on machine" for an intern's mess photo (CW Office, H4).
 *
 * The current photo (submitted or approved) is turned into a machine face and
 * sent to ONE online face machine under a test pin: 98 + the intern's pin
 * digits, so it never touches the real pin. The machine answers the photo
 * command, and reports an error (ERRORLOG, recorded on the command) when it
 * can't make a face from the photo. Nobody wants the test pin on a machine, so
 * the next roster run removes it again.
 *
 * Also reports what the machines said about the real pin's face (interns
 * already on the machines).
 */
import { accommodationOwner } from "../accommodation/accommodationOwner.service.js"
import { iclockOwner } from "../iclock/iclockOwner.service.js"
import { iclockQueries } from "../iclock/iclockQueries.service.js"
import { bioPhotoCommand, describeMachineError, userInfoCommand } from "../iclock/protocol.js"
import { faceUrlFor, recordRequestFace } from "./scanner-faces.service.js"
import { ensureInternPin, internName } from "./internDiners.service.js"

const ONLINE_WITHIN_MS = 5 * 60 * 1000
/** A machine can report a face error (ERRORLOG) shortly after answering OK. */
const SETTLE_MS = 20 * 1000
const NO_ANSWER_MS = 10 * 60 * 1000

export const testPinFor = (pin) => (pin ? `98${pin.slice(2)}` : "")

/** Send the request's current photo to one online machine. { ok, message } */
export const startInternPhotoTest = async (request, { by = null, now = Date.now() } = {}) => {
  const photoRef = request?.h4?.messPhoto?.fileRef
  if (!photoRef) return { ok: false, message: "There is no photo to check" }
  const devices = (await iclockQueries.listSyncDevices()).filter((d) => d.lastSeenAt && now - new Date(d.lastSeenAt).getTime() <= ONLINE_WITHIN_MS)
  if (!devices.length) return { ok: false, message: "No face machine is online right now" }
  const pin = await ensureInternPin(request._id)
  if (!pin) return { ok: false, message: "Couldn't give the intern a machine ID. Try again." }
  const testPin = testPinFor(pin)
  const name = internName(request)
  const stored = await recordRequestFace({ rollNumber: testPin, photo: { ref: photoRef }, actorId: by || "", fields: { name: `Photo check ${name}`.slice(0, 24), onScanner: false } })
  if (!stored.ok) {
    await accommodationOwner.setH4Dining(request._id, { check: { sn: "", testPin, commandId: 0, photoRef, requestedAt: new Date(now), by, problem: stored.problem } })
    return { ok: true }
  }
  const device = devices[0]
  const url = faceUrlFor({ rollNumber: testPin, face: stored.face })
  const ref = (kind) => ({ kind, key: testPin })
  const user = await iclockOwner.queueCommand({ sn: device.sn, command: userInfoCommand({ pin: testPin, name: `Photo check ${name}`.slice(0, 24) }), ref: ref("roster-user"), createdBy: by })
  const photo = await iclockOwner.queueCommand({ sn: device.sn, command: bioPhotoCommand({ pin: testPin, url }), ref: ref("roster-face"), createdBy: by })
  // Tell the roster the test person is coming, so it tracks and later removes them.
  await iclockOwner.setRosterPending(device.sn, testPin, { op: "add", commandIds: [user.commandId, photo.commandId], faceSha: stored.face.sha256, name })
  await accommodationOwner.setH4Dining(request._id, { check: { sn: device.sn, testPin, commandId: photo.commandId, photoRef, requestedAt: new Date(now), by } })
  return { ok: true }
}

/**
 * { check, machines } for the H4 page.
 * check.status: none | checking | works | refused | noAnswer | outdated
 * machines: what each machine said about the intern's face on their real pin.
 */
export const internPhotoStatus = async (request, { now = Date.now() } = {}) => {
  const dining = request?.h4?.dining || {}
  const photoRef = request?.h4?.messPhoto?.fileRef || ""
  const check = dining.check
  let result = { status: "none" }
  if (check?.requestedAt) {
    const base = { at: check.requestedAt, outdated: Boolean(photoRef && check.photoRef !== photoRef) }
    if (check.problem) result = { ...base, status: "refused", message: check.problem }
    else {
      const command = check.sn ? await iclockQueries.findCommand(check.sn, check.commandId) : null
      const answered = command?.doneAt ? new Date(command.doneAt).getTime() : 0
      if (!command) result = { ...base, status: "noAnswer" }
      else if (command.machineError?.code) result = { ...base, status: "refused", message: describeMachineError(command.machineError.code, command.machineError.message) }
      else if (command.status === "failed" || (command.returnCode != null && command.returnCode !== 0))
        result = { ...base, status: "refused", message: describeMachineError(String(command.returnCode ?? "")) }
      else if (command.status === "done" && now - answered >= SETTLE_MS) result = { ...base, status: "works" }
      else if (now - new Date(check.requestedAt).getTime() > NO_ANSWER_MS) result = { ...base, status: "noAnswer" }
      else result = { ...base, status: "checking" }
    }
  }

  const machines = []
  if (dining.pin) {
    const devices = await iclockQueries.listSyncDevices()
    const states = await iclockQueries.listRosterStates(devices.map((d) => d.sn), { pin: dining.pin })
    for (const device of devices) {
      const row = states.find((s) => s.sn === device.sn)
      if (!row) continue
      const last = row.lastResult || {}
      machines.push({
        sn: device.sn,
        name: device.alias || device.sn,
        onMachine: Boolean(row.onMachine),
        pending: Boolean(row.pending?.op),
        faceOk: last.ok === true && last.op !== "remove" ? true : last.ok === false ? false : null,
        message: last.ok === false ? last.message || describeMachineError(last.error || "", "") : "",
      })
    }
  }
  return { pin: dining.pin || "", check: result, machines }
}

export default { startInternPhotoTest, internPhotoStatus, testPinFor }
