Set the queue timeout before deployment to release stalled locks. The timeout lets workers retry queued requests and records expired locks in the queue log.

The queue needs a timeout because stalled workers retain locks indefinitely. Set the queue timeout before deployment and record every expired lock in the queue log.

The queue timeout releases stalled locks. Workers retry queued requests after the timeout expires and record the expired locks before accepting more requests from the queue.
