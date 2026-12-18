// Schema projection; regenerate with node tools/scripts/build-authorization-types.mjs.
import type { DecisionEffectBinding } from '../effects/decision-binding.js';

import type { HostPolicyRenewal } from '../effects/host-registry/schema-types.js';

export type AuthorizationAdoptionPlan = {
  "schemaVersion": "aiwg.authorization-adoption-plan.v1";
  "evaluatedAt": string;
  "projectDir": string;
  "policyDigest": string;
  "evidenceDiscovery": string;
  "evidenceSelected": number;
  "digestCoverage": string;
  "userPolicy": string;
  "inputs": Array<{
    "path": string;
    "kind": "project-config" | "policy-layer" | "artifact-location" | "legacy-manifest" | "evidence";
    "status": "read" | "absent" | "unreadable" | "unsupported";
    "sha256"?: string;
  }>;
  "preserved": Array<{
    "source": string;
    "kind": "deny" | "review-gate";
    "field": string;
    "reason": string;
  }>;
  "unrepresentable": Array<{
    "source": string;
    "field": string;
    "reason": string;
  }>;
  "findings": Array<{
    "source": string;
    "kind": "ambiguous" | "stale" | "unsupported";
    "field": string;
    "reason": string;
  }>;
  "configuration": {
    "wouldConvert": Array<string>;
    "diagnostics": Array<string>;
    "nativeApproval": false;
    "recommendation": string;
  };
  "proposals": Array<{
    "source": string;
    "status": "needs-input" | "requires-reapproval";
    "needsInput": Array<string>;
    "subjects": Array<string>;
    "scope"?: {
      "categories": Array<string>;
      "targets": Array<string>;
      "environments": Array<string>;
      "resources": Array<string>;
      "verbs": Array<string>;
    };
    "expiresAt"?: string;
    "maxUses"?: number;
    "maxImpact": "low" | "medium";
    "digest"?: string;
    "request"?: {
      "tool": "aiwg_authorization_grant_request";
      "arguments": {
        "categories": Array<string>;
        "targets": Array<string>;
        "environments": Array<string>;
        "resources": Array<string>;
        "verbs": Array<string>;
        "maxImpact": "low" | "medium";
        "expiresAt": string;
        "maxUses"?: number;
      };
    };
  }>;
  "grants": Array<never>;
  "granted": false;
};

export type AuthorizationGrantV1 = {
  "apiVersion": "authorization-grant.aiwg.io/v1";
  "grantId": string;
  "scope": {
    "categories": Array<string>;
    "targets": Array<string>;
    "environments": Array<"local" | "development" | "test" | "testnet" | "staging">;
    "resources": Array<string>;
    "verbs": Array<string>;
  };
  "constraints": {
    "reversible": true;
    "maxImpact": "low" | "medium";
    "exclusions": ["secrets","destructive","production","policy-override"];
    "maxUses"?: number;
    "conditions": Array<string>;
  };
  "grantedBy": {
    "kind": "human";
    "id": string;
    "issuer": string;
    "authenticationRef": string;
  };
  "provenance": {
    "provider": string;
    "sessionId": string;
    "userTurnDigest": string;
    "nativeEventRef"?: string;
  };
  "questionDigest": string;
  "policyVersion": string;
  "createdAt": string;
  "expiresAt": (string | "until-revoked");
  "revocation": ({
    "state": "active";
  } | {
    "state": "revoked";
    "revokedAt": string;
    "decisionEventId": string;
  });
  "supersedes"?: string;
  "revokes"?: string;
};

export type AuthorizationGrantV2 = {
  "apiVersion": "authorization-grant.aiwg.io/v2";
  "grantId": string;
  "scope": {
    "categories": Array<string>;
    "targets": Array<string>;
    "environments": Array<"local" | "development" | "test" | "testnet" | "staging">;
    "resources": Array<string>;
    "verbs": Array<string>;
  };
  "constraints": {
    "reversible": true;
    "maxImpact": "low" | "medium";
    "exclusions": ["secrets","destructive","production","policy-override"];
    "maxUses"?: number;
    "conditions": Array<string>;
  };
  "grantedBy": {
    "kind": "human";
    "id": string;
    "issuer": string;
    "authenticationRef": string;
  };
  "provenance": {
    "provider": string;
    "sessionId": string;
    "userTurnDigest": string;
    "nativeEventRef"?: string;
  };
  "questionDigest": string;
  "policyVersion": string;
  "createdAt": string;
  "expiresAt": (string | "until-revoked");
  "revocation": ({
    "state": "active";
  } | {
    "state": "revoked";
    "revokedAt": string;
    "decisionEventId": string;
  });
  "supersedes"?: string;
  "revokes"?: string;
  "tier": "standard" | "administrative" | "break-glass";
  "signer": {
    "keyId": string;
    "principal": string;
    "delegationRef"?: string;
  };
  "actionDigest"?: string;
  "reason"?: string;
  "reviewRequiredBy"?: string;
  "keyId": string;
  "delegationRef": string;
} & ({
  "tier": "standard";
} | {
  "tier": "administrative";
  "actionDigest": string;
} | {
  "tier": "break-glass";
  "actionDigest": string;
  "reason": string;
  "reviewRequiredBy": string;
});

export type AuthorizationApproval = {
  "payloadType": "application/vnd.aiwg.authorization-approval.v1+json";
  "payload": string;
  "signatures": Array<{
    "keyid": string;
    "sig": string;
  }>;
};

export type AuthorizationGrantV3 = {
  "apiVersion": "authorization-grant.aiwg.io/v3";
  "grantId": string;
  "scope": {
    "categories": Array<string>;
    "targets": Array<string>;
    "environments": Array<"local" | "development" | "test" | "testnet" | "staging">;
    "resources": Array<string>;
    "verbs": Array<string>;
  };
  "constraints": {
    "reversible": true;
    "maxImpact": "low" | "medium";
    "exclusions": ["secrets","destructive","production","policy-override"];
    "maxUses"?: number;
    "conditions": Array<string>;
  };
  "grantedBy": {
    "kind": "human";
    "id": string;
    "issuer": string;
    "authenticationRef": string;
  };
  "provenance": {
    "provider": string;
    "sessionId": string;
    "userTurnDigest": string;
    "nativeEventRef"?: string;
  };
  "questionDigest": string;
  "policyVersion": string;
  "createdAt": string;
  "expiresAt": (string | "until-revoked");
  "revocation": ({
    "state": "active";
  } | {
    "state": "revoked";
    "revokedAt": string;
    "decisionEventId": string;
  });
  "supersedes"?: string;
  "revokes"?: string;
  "tier": "standard" | "administrative" | "break-glass";
  "signer": {
    "keyId": string;
    "principal": string;
    "delegationRef"?: string;
  };
  "actionDigest"?: string;
  "reason"?: string;
  "reviewRequiredBy"?: string;
  "keyId": string;
  "delegationRef": string;
  "approvalProof": AuthorizationApproval;
} & ({
  "tier": "standard";
} | {
  "tier": "administrative";
  "actionDigest": string;
} | {
  "tier": "break-glass";
  "actionDigest": string;
  "reason": string;
  "reviewRequiredBy": string;
});

export type HitlPolicy = {
  "version": "1";
  "enabled": boolean;
  "sessionHook"?: boolean;
  "reviewedAt": string;
  "maxAgeSeconds": number;
  "expiresAt": string;
  "profiles": Record<string, {
    "categories": Array<"repo.read" | "repo.edit" | "docs.edit" | "test.run" | "testnet.configure">;
    "repos": Array<string>;
    "environments": Array<"local" | "development" | "test" | "testnet">;
    "resources": Array<string>;
    "reversible": true;
    "maxImpact": "low" | "medium";
    "expiresAt": string;
  }>;
  "deny": Array<{
    "categories"?: Array<string>;
    "repos"?: Array<string>;
    "environments"?: Array<string>;
    "resources"?: Array<string>;
  }>;
  "requireReview": Array<{
    "categories"?: Array<string>;
    "repos"?: Array<string>;
    "environments"?: Array<string>;
    "resources"?: Array<string>;
  }>;
  "tiers"?: {
    "standard"?: {
      "categories": Array<string>;
      "maxLifetimeSeconds": number;
      "threshold": number;
      "maxUses"?: number;
    };
    "administrative"?: {
      "categories": Array<string>;
      "maxLifetimeSeconds": number;
      "threshold": number;
      "maxUses"?: number;
    };
    "break-glass"?: {
      "categories": Array<string>;
      "maxLifetimeSeconds"?: number;
      "threshold": number;
      "maxUses"?: number;
      "notifications"?: Array<({
        "type": "activity-log";
      } | {
        "type": "webhook";
        "url": string;
        "secretEnv": string;
      })>;
    };
  };
};

export type HitlProfile = {
  "categories": Array<"repo.read" | "repo.edit" | "docs.edit" | "test.run" | "testnet.configure">;
  "repos": Array<string>;
  "environments": Array<"local" | "development" | "test" | "testnet">;
  "resources": Array<string>;
  "reversible": true;
  "maxImpact": "low" | "medium";
  "expiresAt": string;
};

export type HitlSelector = {
  "categories"?: Array<string>;
  "repos"?: Array<string>;
  "environments"?: Array<string>;
  "resources"?: Array<string>;
};

export type HitlTierCeiling = {
  "categories": Array<string>;
  "maxLifetimeSeconds": number;
  "threshold": number;
  "maxUses"?: number;
};

export type HitlAction = {
  "category": string;
  "repo": string;
  "environment": string;
  "resources": Array<(string | string)>;
  "reversible": boolean;
  "impact": "low" | "medium" | "high";
  "actor"?: string;
  "inputDigest"?: string;
  "target"?: string;
  "verb"?: string;
  "projectId"?: string;
  "policyRenewal"?: HostPolicyRenewal;
};

export type HitlReceipt = {
  "kind": "hitl-authorization";
  "tier"?: "standard" | "administrative" | "break-glass";
  "evaluatedAtDigest": string;
  "sessionGrantDigest": string;
  "decision": "auto-authorized" | "escalate" | "deny";
  "reason": string;
  "policyVersion": string;
  "matchedProfile": (string | null);
  "provenance": "platform" | "explicit-deny" | "session-user" | "durable-user" | "project-policy" | "default";
  "expiresAt"?: string;
  "authorizationGrant"?: {
    "grantId": string;
    "effectId": string;
    "recordHash": string;
  };
  "nearestGrant"?: {
    "grantId": string;
    "fields": Array<string>;
  };
  "action": {
    "descriptorDigest": string;
    "category"?: "repo.read" | "repo.edit" | "docs.edit" | "test.run" | "testnet.configure" | "restricted";
    "categoryDigest"?: string;
    "actorDigest"?: string;
    "inputDigest"?: string;
    "reversible"?: boolean;
    "impact"?: "low" | "medium" | "high";
  };
  "scope": ({
    "environmentClass": "local" | "development" | "test" | "testnet" | "restricted";
    "repoDigest": string;
    "environmentDigest": string;
    "resourceDigests": Array<string>;
  } | null);
  "origins": Array<{
    "sourceDigest": string;
    "policyDigest": string;
  }>;
  "decisionEffect"?: DecisionEffectBinding;
  "authorizationGrants"?: Array<{
    "grantId": string;
    "effectId": string;
    "recordHash": string;
  }>;
};
