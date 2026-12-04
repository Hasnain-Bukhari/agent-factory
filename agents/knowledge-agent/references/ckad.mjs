// A reviewed example curriculum and first batch. The runtime treats these as program data.
const verified = '2026-12-04';
const curriculumUrl = 'https://github.com/cncf/curriculum/blob/main/CKAD_Curriculum_v1.37.pdf';
const faqUrl = 'https://docs.linuxfoundation.org/tc-docs/certification/faq-cka-ckad-cks';
const domains = [
  ['Application Design and Build (20%)', [
    ['images', 'Define, build and modify OCI container images'],
    ['workloads', 'Select and use suitable workload resources'],
    ['multi', 'Apply multi-container Pod patterns including init containers and sidecars'],
    ['volumes', 'Use persistent and ephemeral volumes']
  ]],
  ['Application Deployment (20%)', [
    ['strategies', 'Implement blue/green and canary deployment strategies with Kubernetes primitives'],
    ['rollouts', 'Manage Deployments and rolling updates'],
    ['helm', 'Deploy existing packages with Helm'],
    ['kustomize', 'Customize Kubernetes manifests with Kustomize']
  ]],
  ['Application Observability and Maintenance (15%)', [
    ['api', 'Recognize API deprecations and migrate manifests'],
    ['probes', 'Implement health checks and probes'],
    ['monitor', 'Monitor applications with built-in CLI tools'],
    ['logs', 'Retrieve and use container logs'],
    ['debug', 'Debug Kubernetes applications']
  ]],
  ['Application Environment, Configuration and Security (25%)', [
    ['extensions', 'Discover and use CRDs and operator-managed resources'],
    ['admission', 'Explain authentication, authorization and admission control'],
    ['budgets', 'Explain requests, limits and quotas'],
    ['requirements', 'Define resource requirements in workloads'],
    ['configmaps', 'Create and consume ConfigMaps'],
    ['secrets', 'Create and consume Secrets'],
    ['accounts', 'Select and use ServiceAccounts'],
    ['security', 'Apply application security contexts and Linux capabilities']
  ]],
  ['Services and Networking (20%)', [
    ['policy', 'Apply and reason about NetworkPolicies'],
    ['services', 'Expose applications through Services and troubleshoot access'],
    ['ingress', 'Expose applications using Ingress rules']
  ]]
];

const milestones = [
  { title: 'Build and run workloads', outcome: 'Build an image, select workload controllers, compose Pods and verify storage behavior.' },
  { title: 'Ship and configure applications', outcome: 'Release, roll back, package and configure applications with resource and identity controls.' },
  { title: 'Expose, observe and repair applications', outcome: 'Trace traffic and diagnose application failures with reproducible evidence.' },
  { title: 'Demonstrate exam readiness', outcome: 'Complete timed mixed labs and close the gaps in the weighted scorecard.' }
];

const weeks = [
  ['Local workflow', 'Create a disposable cluster and work safely with manifests, namespaces and selectors.', ['workloads','monitor','logs','debug','services']],
  ['Pods and workload controllers', 'Select, create and inspect controllers with clear ownership and reconciliation evidence.', ['workloads','rollouts','debug']],
  ['Composed and scheduled workloads', 'Build a multi-container Pod and choose controllers for reliable batch execution.', ['multi','workloads','logs']],
  ['Images and storage', 'Build, load and run an image and demonstrate both ephemeral and persistent data behavior.', ['images','volumes','workloads','multi']],
  ['Release strategies', 'Perform controlled updates, reversible releases and traffic shifts.', ['strategies','rollouts','services','probes']],
  ['Helm and Kustomize', 'Inspect, deploy and revise packages and overlays while checking rendered manifests.', ['helm','kustomize','rollouts']],
  ['Configuration and resource budgets', 'Inject application settings and set workload resources within namespace policies.', ['configmaps','secrets','budgets','requirements']],
  ['Application identity and security', 'Diagnose access decisions and apply least-privilege workload settings.', ['accounts','admission','security','extensions','configmaps','secrets','budgets','requirements']],
  ['Service networking and DNS', 'Expose an app and isolate name resolution, selector and transport failures.', ['services','debug','monitor']],
  ['Ingress and NetworkPolicy', 'Route incoming HTTP and verify workload connectivity rules with positive and negative checks.', ['ingress','policy','services']],
  ['Observability', 'Implement probes and correlate health, logs, events and resource metrics.', ['probes','logs','monitor','debug']],
  ['Maintenance and debugging', 'Migrate deprecated APIs and repair configuration, workload and networking failures.', ['api','debug','logs','services','policy','ingress','probes','monitor']],
  ['Mixed practical scenarios', 'Ship and recover a small service under realistic constraints while recording evidence.', ['images','workloads','multi','volumes','strategies','rollouts','helm','kustomize','api','probes','monitor','logs','debug','extensions','admission','budgets','requirements','configmaps','secrets','accounts','security','policy','services','ingress']],
  ['Timed practice and weak areas', 'Improve task throughput and close the weakest evidence-backed competencies.', ['budgets','requirements','accounts','security','strategies','rollouts','ingress','policy','services','debug']],
  ['Mock examinations', 'Complete timed mixed drills and a two-hour mock, then prioritize gaps by domain weight and evidence.', ['images','workloads','multi','volumes','strategies','rollouts','helm','kustomize','api','probes','monitor','logs','debug','extensions','admission','budgets','requirements','configmaps','secrets','accounts','security','policy','services','ingress']],
  ['Final revision and readiness', 'Repeat the highest-value scenarios and verify exam conditions and readiness without cramming.', ['images','workloads','multi','volumes','strategies','rollouts','helm','kustomize','api','probes','monitor','logs','debug','extensions','admission','budgets','requirements','configmaps','secrets','accounts','security','policy','services','ingress']]
].map(([title, objective, competencies]) => ({ title, objective, competencies }));

// Each row supplies the objective, lab and observable assessment criterion for one calendar slot.
const weekdayRows = [
  [
    'Local cluster and context|monitor,debug|Create a disposable kind cluster and distinguish the client, API server and node responsibilities.|Create a named cluster with an isolated kubeconfig and inspect the API and node readiness.|Provide redacted context and Ready-node outputs and explain the client-to-node chain.',
    'Objects, YAML and reconciliation|workloads,monitor|Apply a small Pod manifest and distinguish desired spec from observed status.|Draft a Pod YAML, run a dry run, apply it and compare spec with status.|Explain who updates status and locate the image and readiness fields.',
    'Essential kubectl commands|monitor,logs,debug|Inspect, create, update and troubleshoot a basic Kubernetes resource independently.|Generate a Pod manifest, start nginx, query events and logs, then recreate from YAML.|Pick the right command for events, logs and manifest generation and show its result.',
    'Namespaces and safe targeting|monitor,debug|Demonstrate how namespaces and contexts scope operations.|Run two same-named Pods in two lab namespaces and compare all-namespace and explicit namespace queries.|Explain why both names are valid and find a Pod using the intended context and namespace.',
    'Labels, selectors and Service backends|services,debug|Demonstrate how labels connect a Service to Pods and diagnose a selector mismatch.|Select two labeled Pods, inspect the EndpointSlice, then repair one deliberate mismatch.|Use selector and endpoint evidence to explain why only matching backends appear.'
  ],
  [
    'Pod lifecycle|workloads,monitor|Differentiate Pod phase, container state and readiness using live output.|Start a healthy Pod and a Pod with an invalid image, then inspect both.|Identify the failing condition and cite the event or container state that proves it.',
    'ReplicaSets and ownership|workloads,debug|Explain how a ReplicaSet matches and replaces Pods.|Observe a lab ReplicaSet before and after deleting one explicitly named disposable replica.|Identify the owner reference and explain why the replacement has a different UID.',
    'Deployments and template updates|workloads,rollouts|Explain the relationship between a Deployment, its ReplicaSets and Pods.|Create a Deployment and observe ReplicaSets after changing an image in its template.|Trace the new Pods to the new ReplicaSet and explain the old ReplicaSet.',
    'Scaling and selectors|workloads,rollouts|Scale a Deployment and verify reconciliation against its Pod selector.|Scale from one to three replicas and compare desired, available and ready counts.|Show a stable rollout and diagnose a deliberately incorrect list selector.',
    'Choosing controllers|workloads,debug|Choose Deployments, StatefulSets or DaemonSets from placement and identity requirements.|Compare manifests and demonstrate DaemonSet node coverage and StatefulSet identity in a local lab.|Justify controller selection for a stateless API, node agent and stateful worker.'
  ],
  [
    'Shared networking in a Pod|multi|Use localhost between containers in a single Pod and explain shared networking boundaries.|Build an application plus observer Pod and have the observer fetch the app over localhost.|Contrast shared network namespace with separate container process and filesystem views.',
    'Init containers|multi,debug|Gate application startup on a correctly completing init container.|Have an init container write a file into a shared volume then introduce a failing init command.|Use Pod status and the named init container logs to explain the blocked startup.',
    'Sidecar patterns|multi,logs|Select a sidecar pattern and inspect application and sidecar lifecycle separately.|Send application output to a shared volume and read it from a lab sidecar.|Collect both containers’ logs and explain startup and termination considerations.',
    'Jobs, retries and parallelism|workloads,logs|Use completion, retry and parallelism settings for finite work.|Run terminating Jobs with different retry and completion settings and inspect their result.|Choose backoff and completions for a retryable task and interpret failed Pod logs.',
    'CronJob scheduling|workloads|Configure recurring work and verify the resulting Job template.|Schedule a local CronJob, review concurrency settings and trigger one Job from its template.|Explain missed schedules and verify an actual Job’s owner or creation origin.'
  ],
  [
    'OCI image construction|images|Build and inspect an OCI image with an explicit command and reproducible tag.|Write a small Dockerfile, build two versions and inspect image metadata.|Explain the entrypoint and command fields and prove which image version was built.',
    'Image loading and pull behavior|images,debug|Run a locally built image and fix a pull failure by checking tag and policy.|Load the image into the disposable cluster, deliberately use a wrong tag and repair it.|Use events and the resolved container image to identify the error and correction.',
    'Ephemeral storage|volumes,multi|Use emptyDir to share data and predict its lifetime.|Write data from one container and observe it from another, then recreate the lab Pod.|Explain the difference between container restart and Pod replacement for the data.',
    'PersistentVolumeClaims|volumes|Mount a PVC and demonstrate that data survives a lab Pod replacement.|Bind a claim on a storage-enabled local cluster and mount it from two successive lab Pods.|Show the claim is Bound and the replacement Pod reads the same marker.',
    'Volume selection and diagnosis|volumes,debug|Choose ephemeral or persistent storage and distinguish Pending claims from mount failures.|Compare an emptyDir workload with a PVC workload and diagnose a deliberately unresolved claim.|Explain access modes and name the first condition or event to inspect.'
  ],
  [
    'Rolling update controls|rollouts,probes|Set maxSurge and maxUnavailable and observe the effect of readiness on a rollout.|Roll out a new Deployment template while capturing available replicas.|Explain the settings and show when newly ready replicas enter service.',
    'Rollback and stalled releases|rollouts,debug|Diagnose a stalled update and restore a known-good Deployment revision.|Introduce a bad image, inspect rollout status and history, then restore the previous revision.|Prove the final image, availability and revision state.',
    'Blue/green traffic switching|strategies,services|Shift a Service selector between two ready application versions and reverse it.|Deploy blue and green lab versions and compare responses before and after selector changes.|Explain how endpoint evidence proves the transition and rollback.',
    'Canary with Kubernetes primitives|strategies,services|Run a small canary alongside stable replicas and explain the limits of replica-based routing.|Expose stable and canary Pods under one selector and inspect endpoint composition.|Explain why endpoint proportion is an approximation and demonstrate a safe rollback.',
    'Release verification drill|rollouts,strategies,probes|Choose and execute an appropriate release approach from an availability constraint.|Release an app into a lab with one bad candidate and document the stop or rollback decision.|Defend the strategy using readiness, rollout and response evidence.'
  ],
  [
    'Chart discovery and rendering|helm|Identify a chart’s inputs and inspect rendered manifests before installing.|Use helm show and helm template against a pinned chart in a lab workspace.|Point to the changed value in the resulting manifest and explain the chart versus release.',
    'Helm install and inspect|helm|Install an existing package into a named lab namespace and inspect release state.|Install with a small values override, then inspect the release and Kubernetes objects.|Show the release namespace, applied value and workload result.',
    'Helm upgrade and rollback|helm,rollouts|Use Helm history to restore a release revision.|Change values in a lab release, inspect upgrade output and roll back.|Compare revision history, rendered values and the resulting Pod template.',
    'Kustomize bases and overlays|kustomize|Render two environment overlays from one shared base.|Create dev and test overlays with image and replica differences and render both.|Show the base is unchanged and explain where the output changes originate.',
    'Kustomize patches and deploy|kustomize,debug|Patch an overlay and validate the generated object targets.|Add a scoped patch and build before applying to the local cluster.|Locate the patched field and diagnose a patch that matches the wrong target.'
  ],
  [
    'ConfigMaps as env and files|configmaps|Consume configuration through environment variables and volume mounts.|Configure a sample app both ways, change a value and observe each update behavior.|Explain why env-based values require replacement and what to expect from a mounted file.',
    'Secret consumption|secrets|Use a synthetic Secret through keyed env and volume references without exposing its contents.|Create placeholder data, mount one key and verify presence without logging values.|Identify the reference fields and explain why base64 alone offers no confidentiality.',
    'Container requests and limits|budgets,requirements|Set CPU and memory resources and explain scheduling and limit effects.|Apply resource settings and compare requested resources with observed metrics if available.|Interpret units and distinguish scheduling failure, throttling and memory termination.',
    'Quota and LimitRange|budgets,requirements,admission|Diagnose rejected or defaulted workloads under namespace resource constraints.|Set quotas and defaults in a disposable namespace and try one compliant and one noncompliant request.|Use admission feedback and accepted object fields to explain both outcomes.',
    'Configuration failure drill|configmaps,secrets,budgets,requirements,debug|Repair a workload with one absent key and an incompatible resource budget.|Fix staged errors using object descriptions and events, then verify the running workload.|Present the two causes and independent evidence of both fixes.'
  ],
  [
    'ServiceAccount identity|accounts,admission|Assign a scoped ServiceAccount and explain the identity a workload uses.|Link a lab workload to its ServiceAccount and inspect token mount settings without exposing tokens.|Distinguish the caller identity from permissions and explain automount implications.',
    'Authorization and admission|admission,accounts|Separate authentication, authorization and admission using observable checks.|In the lab, compare a read grant, denied write and a policy-rejected workload.|Classify each failure stage and justify a least-privilege correction.',
    'SecurityContext and capabilities|security|Run an app as non-root and reduce privileges with a working SecurityContext.|Apply non-root, no privilege escalation and dropped capabilities to a compatible lab image.|Explain Pod versus container scope and show identity and readiness evidence.',
    'CRDs and operator reconciliation|extensions,monitor|Discover an extended resource and distinguish stored custom state from controller behavior.|Use a trusted local operator lab or a minimal CRD and inspect its group, schema and resource status.|Explain which result proves API discovery and which would prove operator reconciliation.',
    'Identity and policy integration|accounts,security,admission,extensions|Diagnose an application blocked by access or workload policy using least-privilege changes.|Inspect a lab denial, narrow the fix and submit only safe resource evidence.|Explain why the correction belongs in its chosen layer and how you verified it.'
  ],
  [
    'ClusterIP and port mapping|services|Map a Service port to a named container port and prove in-cluster reachability.|Expose a lab HTTP Pod through ClusterIP and test the Service from a disposable client.|Trace port, targetPort and listener evidence using the live endpoints.',
    'DNS and namespace resolution|services,debug|Predict short-name and fully qualified Service lookup behavior across namespaces.|Resolve and query a Service from clients in two lab namespaces.|Explain the differing results using namespace and DNS search behavior.',
    'EndpointSlice troubleshooting|services,debug,monitor|Separate selector, readiness and target-port problems using EndpointSlices.|Introduce each fault in the lab and gather one discriminating observation per fault.|Choose and justify the first check for each symptom.',
    'Service access patterns|services|Compare ClusterIP, NodePort and port-forward for a development access requirement.|Try internal access and local port-forward, then inspect a local NodePort object.|Choose the access mechanism and explain each affected network boundary.',
    'End-to-end connectivity triage|services,debug|Trace DNS, Service, endpoints and listener in a consistent order.|Use a misconfigured local manifest and collect evidence at each layer.|Identify the first failing layer and show that the narrowly scoped fix restores traffic.'
  ],
  [
    'Ingress prerequisites and routes|ingress,services|Configure a lab Ingress host and path against a verified controller and Service.|Deploy a hosted rule on a local controller and test matching and unmatched requests.|Explain the controller dependency and trace one route to its backend.',
    'Ingress path and backend faults|ingress,debug|Diagnose path matching, class and backend port mistakes.|Introduce a single route fault on the disposable cluster, then repair it.|Show the symptoms and the exact Ingress or Service field responsible.',
    'NetworkPolicy isolation|policy|Explain direction-specific Pod isolation and verify default-deny ingress.|On a compatible local CNI, compare connectivity before and after policy application.|Show both tests and explain why an unsupported CNI cannot prove enforcement.',
    'Selector-based allow rules|policy,services|Allow only selected Pods or namespaces and verify both positive and negative traffic.|Use separate labeled lab namespaces, then test intended and unintended clients.|Identify which selectors and rules admitted each flow.',
    'Egress, DNS and policy debugging|policy,debug|Preserve necessary egress while diagnosing a local policy regression.|Use controlled local endpoints for an egress lab and check DNS behavior explicitly.|Explain the boundary between name resolution and the network policy decision.'
  ],
  [
    'Readiness probes|probes,services|Show how readiness affects Service endpoint availability.|Configure an HTTP readiness probe and deliberately fail then restore its endpoint.|Correlate the Ready condition with EndpointSlice readiness and successful requests.',
    'Liveness and startup probes|probes,debug|Choose probe roles and avoid restarting a healthy slow-starting application.|Configure a startup probe and compare behavior with a lab setup that lacks it.|Use restart counts and events to explain the failure and mitigation.',
    'Container logs and events|logs,monitor,debug|Choose current, previous and named-container logs and correlate them with events.|Troubleshoot a crashing container in a local multi-container Pod.|Submit the relevant log and event and explain what each can establish.',
    'Metrics and built-in CLI evidence|monitor,budgets|Compare resource specifications, object status and observed CPU or memory metrics.|Query a metrics-enabled lab, inspect specifications and recognize an unavailable metrics API.|Explain why resource demand and configured requests show different things.',
    'Triage a declining application|probes,logs,monitor,debug|Construct a minimal evidence trail for an unhealthy rolling release.|Compare status, events and logs for failing and healthy replicas, then repair the lab manifest.|Explain the root cause and show improved readiness and rollout health.'
  ],
  [
    'API discovery and migration|api,monitor|Identify a removed or deprecated API and validate a supported replacement manifest.|Use live API discovery and compare old and current fields before validating the replacement.|Identify the group/version change and prove the new schema is served.',
    'Crash and image pull diagnosis|debug,logs,monitor|Distinguish image download failures from an application crash loop.|Fix a bad lab image tag and a bad application entrypoint in separate exercises.|Show one event and one previous-log clue that distinguish the cases.',
    'Pending and resource failures|debug,budgets,requirements,volumes|Separate scheduling resource constraints from unresolved storage claims.|Debug one resource-infeasible Pod and one missing claim in the lab.|Name the first discriminating scheduling event and validate each correction.',
    'Configuration and routing incident|debug,services,policy,ingress,configmaps|Isolate the earliest failing layer of an app connectivity incident.|Repair a staged fault across configuration, probes, Services and routing in a disposable cluster.|Present a short timeline and at least one independent successful end-to-end check.',
    'Maintenance under time limit|api,probes,monitor,logs,debug|Repair a legacy app manifest and demonstrate healthy behavior within a time budget.|Convert the manifest, apply it to the test namespace and verify readiness and logs.|Use current API discovery and observed health as acceptance evidence.'
  ],
  [
    'From image to healthy workload|images,workloads,multi,volumes,probes|Build and run a small workload with storage and health checks in one scenario.|Integrate a local image, shared volume and readiness check with a supporting container.|Demonstrate how each item contributes to a healthy workload.',
    'Packaged delivery and rollback|helm,kustomize,rollouts,strategies|Choose a packaging path and execute a reversible release.|Render an overlay and a chart, then deploy one into an isolated lab namespace.|Produce the resulting version evidence and demonstrate a successful rollback.',
    'Configured least-privilege app|accounts,security,configmaps,secrets,budgets,requirements,admission,extensions|Deliver an app with synthetic settings, scoped identity and bounded resources.|Apply a resource policy, ServiceAccount, custom-resource dependency and constrained workload.|Explain policy decisions and verify app behavior without exposing secrets.',
    'Routed service with constrained traffic|services,ingress,policy,debug|Expose an app through a route and enforce intended network flows.|Configure local Ingress and NetworkPolicy and test authorized and blocked client paths.|Show route selection, backend readiness and two connectivity outcomes.',
    'Upgrade and observe a failing release|api,probes,logs,monitor,debug|Modernize an API and diagnose why the replacement does not become ready.|Migrate a staged workload and recover from one probe or configuration bug.|Submit final readiness and the diagnostic clue that led to the fix.'
  ],
  [
    'Timed resource and configuration drills|budgets,requirements,configmaps,secrets|Complete four resource or configuration tasks in 45 minutes with explicit checks.|Create approved CPU and memory settings and wire two synthetic configuration inputs.|Verify both resource values and configuration presence, then identify the slowest step.',
    'Timed release and rollback drills|rollouts,strategies,helm,kustomize|Execute and verify a reversible change within 45 minutes.|Build one overlay, upgrade a lab release and prove rollback with versioned responses.|Score completed outcomes and whether evidence was retrieved before time expired.',
    'Timed authorization and security drills|accounts,security,admission,extensions|Restore a scoped app without adding unnecessary privileges.|Repair a ServiceAccount mapping, workload security settings and one rejected object.|Show the minimum correction and one positive and negative authorization outcome.',
    'Timed routing and diagnostics|ingress,policy,services,debug|Resolve common connectivity failures within 45 minutes.|Triage three isolated issues across Service, Ingress and network policy.|Record evidence and elapsed time by incident and justify the repair order.',
    'Repair top two weak areas|rollouts,requirements,debug|Close the two lowest demonstrated skills using an unfamiliar practice variant.|Repeat equivalent tasks with different inputs and use a stricter time budget if already mastered.|Compare prior failure evidence with fresh successful results.'
  ],
  [
    'Mock section A: workloads and delivery|images,workloads,multi,volumes,strategies,rollouts,helm,kustomize|Complete a timed build-and-release section using only permitted practice references.|Work independently on image, workload, volume and delivery tasks for 50 minutes.|Score observable outcomes and note any tasks that passed only after the clock stopped.',
    'Mock section B: configuration and security|extensions,admission,budgets,requirements,configmaps,secrets,accounts,security|Complete a timed configuration and permissions section.|Implement synthetic configuration, resource budgets and a scoped security posture.|Check each result with a direct artifact and record the reason for any lost points.',
    'Mock section C: networking and maintenance|api,probes,monitor,logs,debug,policy,services,ingress|Complete a timed routing and troubleshooting section, including one migration.|Repair faults in a local app and restore only intended traffic.|Verify each running outcome and identify evidence overlooked under time pressure.',
    'Post-mock correction|debug,requirements,services|Correct three missed tasks from the section mocks using fresh inputs.|Redo the failures with an alternate explanation and compare the diagnostic paths.|Show the corrected evidence and a faster, repeatable verification command.',
    'Reference and time strategy|api,monitor,helm|Rehearse finding a needed API or chart option inside exam-permitted references.|Practice switching between independent tasks, marking uncertain items and revisiting them.|Demonstrate a lookup under two minutes and justify a time cutoff.'
  ],
  [
    'Weighted readiness scorecard|requirements,security,rollouts,services,debug|Prioritize the biggest readiness gap by domain weight and independent evidence.|Compare mock task outcomes and run one new drill in the highest-priority weak area.|Explain the prioritization and update only scores supported by new evidence.',
    'One-pass application deployment|images,workloads,volumes,rollouts,helm,kustomize|Deliver a working app without looking at notes except to confirm syntax.|Build or package an app and prove a resilient rollout in a clean lab namespace.|Verify the final workload, storage and release state using a short evidence checklist.',
    'One-pass application recovery|api,probes,monitor,logs,debug,services,ingress,policy|Recover a broken local app while explaining the smallest meaningful fix.|Combine live API discovery, logs, endpoint inspection and connectivity checks.|Demonstrate restored behavior and explain which observation best isolated the root cause.',
    'One-pass configuration and security|configmaps,secrets,accounts,security,extensions,admission,budgets,requirements|Configure and harden a workload while preserving behavior.|Use synthetic configuration and permissions in a fresh namespace and check accepted settings.|Verify workload readiness and evidence of identity, resource boundaries and restrictive defaults.',
    'Exam logistics and light recall|monitor,debug|Verify the current exam conditions and recall a short troubleshooting checklist.|Revisit official exam instructions, check the device and rehearse your time plan without booking.|Explain permitted references and name the first evidence source for three failure symptoms.'
  ]
];

const weekendRows = [
  ['Rebuild the local workflow', 'Rebuild a namespaced Pod and Service from scratch and identify a deliberate selector mismatch.'],
  ['Controller selection and reconciliation', 'Map three scenarios to controllers and recover a lab Deployment with the wrong image.'],
  ['Multi-container and batch checkpoint', 'Build a shared-volume Pod and compare a Job retry with a CronJob-created Job.'],
  ['Month 1 milestone review', 'Build an image, compose a workload and prove volume behavior in a fresh lab namespace.'],
  ['Reversible release checkpoint', 'Compare rolling, blue/green and canary behavior and show a successful rollback.'],
  ['Packaging checkpoint', 'Render, deploy and roll back a pinned package, then explain a Kustomize overlay diff.'],
  ['Configuration and resource checkpoint', 'Repair malformed configuration and a resource admission failure using distinct evidence.'],
  ['Month 2 milestone review', 'Deploy an app with a scoped ServiceAccount, synthetic settings and resource controls, then verify a reversible release.'],
  ['Service troubleshooting checkpoint', 'Fix a Service with a wrong namespace, selector or port and prove client recovery.'],
  ['Ingress and policy checkpoint', 'Verify a route plus one admitted and one denied local connection.'],
  ['Observability checkpoint', 'Repair a failed release using probe status, logs and one built-in monitoring signal.'],
  ['Month 3 milestone review', 'Migrate a legacy app and troubleshoot both an unhealthy workload and broken traffic.'],
  ['Mixed practical checkpoint', 'Complete one integrated deployment and recovery scenario with checked outcomes from all five domains.'],
  ['Timed mixed checkpoint', 'Work through a 75-minute mixed scenario and reassess one late or incorrect solution.'],
  ['Two-hour practical mock', 'Complete a 120-minute mock in a fresh lab and grade weighted, observable outcomes afterward.'],
  ['Month 4 readiness review', 'Recheck the last weak competencies, review current rules and decide readiness from independent timed work.']
];

const dailyTasks = weekdayRows.flatMap((rows, index) => {
  const week = index + 1;
  const sessions = rows.map((row, offset) => {
    const [title, codes, objective, practice, check] = row.split('|');
    return { day_number: index * 7 + offset + 1, kind: week === 14 || week === 16 ? 'revision' : 'study',
      title, objective, practice, check, estimated_minutes: week === 16 && offset === 4 ? 35 : 60,
      competencies: codes.split(','), assesses: codes.split(',') };
  });
  const [title, objective] = weekendRows[index];
  const cumulative = week % 4 === 0 || week === 15 ? weeks.slice(week === 15 ? 0 : Math.max(0, week - 4), week).flatMap(item => item.competencies) : weeks[index].competencies;
  sessions.push({
    day_number: index * 7 + 6, kind: week === 15 ? 'mock' : week % 4 === 0 ? 'review' : 'catch-up',
    title, objective, practice: week === 15 ? 'Set up the disposable lab before timing. Attempt the mock in one continuous two-hour window.' : 'Use the disposable lab. Reserve the first 15 minutes for overdue drills, or go directly into the checkpoint if current.',
    check: 'Submit live-state observations or redacted artifacts, then explain one decision and one fault diagnosis.',
    estimated_minutes: week === 15 ? 120 : 90, competencies: cumulative, assesses: cumulative
  }, {
    day_number: index * 7 + 7, kind: 'rest', title: 'Rest and optional catch-up',
    objective: 'Take a break or finish previously assigned revision at your own pace.',
    practice: 'No new lab.', check: 'No assessment.', estimated_minutes: 0, competencies: [], assesses: []
  });
  return sessions;
});

const resources = {
  'kind-start': doc('Quick Start', 'https://kind.sigs.k8s.io/docs/user/quick-start/#creating-a-cluster',
    ['Installation', 'Creating a Cluster', 'Interacting With Your Cluster'],
    'kind boots a cluster in containers and generates its kubeconfig. Use a separate kubeconfig and named cluster for lab operations. Prerequisites are a running supported container runtime and kubectl. Keeping an explicit context prevents a lab exercise from using an existing cluster.'),
  'cluster-architecture': doc('Cluster Architecture', 'https://kubernetes.io/docs/concepts/architecture/#control-plane-components',
    ['Control plane components', 'kube-apiserver', 'kube-scheduler', 'kubelet'],
    'kubectl talks to the API server. The scheduler picks a node for a Pod and the kubelet on the chosen node works with the runtime to start its containers. A Ready node signals node health; it does not verify any specific application.'),
  'kube-objects': doc('Objects In Kubernetes', 'https://kubernetes.io/docs/concepts/overview/working-with-objects/#object-spec-and-status',
    ['Object spec and status', 'Describing a Kubernetes object', 'Required fields'],
    'A manifest declares desired spec and identifies API version, kind and metadata. Kubernetes reports observed state in status. Saved YAML from a live object can include generated fields; remove those from a reusable manifest. Compare image in spec with conditions in status.'),
  'kubectl-quick': doc('kubectl Quick Reference', 'https://kubernetes.io/docs/reference/kubectl/quick-reference/#creating-objects',
    ['Kubectl context and configuration', 'Creating objects', 'Viewing and finding resources', 'Interacting with running Pods'],
    'Use dry-run plus YAML output to generate a starter manifest, describe to read status and events, and logs to read application output. A Running phase and a Ready condition answer different questions. Some containers emit little output until a request is sent.'),
  'kube-namespaces': doc('Namespaces', 'https://kubernetes.io/docs/concepts/overview/working-with-objects/namespaces/#setting-the-namespace-for-a-request',
    ['Setting the namespace for a request', 'Setting the namespace preference', 'Not all objects are in a namespace'],
    'Namespaces scope names of namespaced resources such as Pods; nodes and PersistentVolumes are cluster-scoped. An explicit namespace flag overrides the context default for that request. Namespace scope alone does not establish network isolation.'),
  'kube-labels': doc('Labels and Selectors', 'https://kubernetes.io/docs/concepts/overview/working-with-objects/labels/#set-references-in-api-objects',
    ['Equality-based requirement', 'LIST and WATCH filtering', 'Set references in API objects', 'Service and ReplicationController'],
    'Labels are key/value metadata. A Service selects a set of Pods by equality-based labels, so a mismatch can yield no usable backends with healthy Pods. Compare a label-filtered list to the Service selector before changing ports.'),
  'kube-service': doc('Service', 'https://kubernetes.io/docs/concepts/services-networking/service/#defining-a-service',
    ['Defining a Service', 'EndpointSlices', 'type: ClusterIP'],
    'The Service controller updates EndpointSlices as selected Pods change. Compare ready endpoints before and after changing the labels, and distinguish the Service port from the container listener selected by targetPort.')
};

function doc(title, final_url, sections, summary) {
  return { title, final_url, sections, summary, source_type: 'official documentation', access: 'free', last_verified_at: verified };
}

function lesson(source_id, estimated_minutes, reason, practice, expected, discussion, supporting, supporting_reason) {
  return { primary: { source_id, estimated_minutes, reason }, practice, expected, discussion, supporting, supporting_reason };
}

const lessons = {
  1: lesson('kind-start', 15, 'Shows how to create a disposable cluster and keep its kubeconfig separate.',
    ['Start your local container runtime. Use the installation section if kind or kubectl is missing. Match the kubectl minor version to the lab server.',
     'Make a temporary directory and use kind’s name and kubeconfig options to create a cluster named ckad-mentor with its own config file.',
     'Point kubectl at that file explicitly. Find the context, inspect the API endpoint and list the nodes. Wait for readiness if a node is still starting.'],
    'The context is kind-ckad-mentor, the API responds and at least one node is Ready. Save those three observations. Omit tokens and internal endpoints from shared output.',
    'What happens between a kubectl request and a container starting on a node? Use the architecture sections as a reference.', 'cluster-architecture', 'Connect the client, API server, scheduler and kubelet to what you observe in the lab.'),
  2: lesson('kube-objects', 15, 'Shows the required manifest fields and the difference between desired and observed state.',
    ['Write an nginx Pod manifest by hand.', 'Check the manifest with a dry run, then apply it in the disposable cluster.', 'Retrieve the stored object and locate the configured image and observed Ready condition.'],
    'A valid manifest is accepted. The stored spec contains your image, and the cluster reports the Pod’s readiness separately.',
    'Which fields came from your manifest and which did the cluster add?'),
  3: lesson('kubectl-quick', 20, 'The command examples cover manifest generation, object inspection and container output.',
    ['Generate an nginx Pod YAML file with a client dry run, then apply it.', 'Inspect the Pod’s status and events and find its container logs.', 'Delete only that named lab Pod and recreate it from the saved manifest.'],
    'The Pod becomes Ready, events show its startup, and the recreated Pod has a new UID. Logs may be empty until nginx receives a request.',
    'When would you use describe, events or logs first?'),
  4: lesson('kube-namespaces', 15, 'Explains request scoping, context defaults and cluster-wide resources.',
    ['Create two disposable namespaces and a same-named Pod in each.', 'List them in each namespace, then across namespaces.', 'Check whether nodes and Pods are listed as namespaced API resources.'],
    'The same Pod name exists in both namespaces. The explicit lookup finds exactly one, and nodes are cluster-scoped.',
    'What could cause a successful kubectl command to show the wrong set of Pods?'),
  5: lesson('kube-labels', 15, 'Connects label filters and Service selectors in the same set of examples.',
    ['Create two healthy lab Pods with different app labels and make a Service selecting one.', 'Inspect the EndpointSlice. Change only the selected Pod’s label to break the match.', 'Repair the label and verify backend selection returns.'],
    'Only the matching Pod provides a ready endpoint. It disappears after the mismatch and returns after the repair.',
    'How would you distinguish missing backends from a wrong targetPort?', 'kube-service', 'Shows why the selected ready backends appear in EndpointSlices and how the ports map.'),
  6: lesson('kubectl-quick', 10, 'A reference for rebuilding and checking objects without a walkthrough.',
    ['Rebuild a namespaced Pod and Service from a clean manifest.', 'Introduce a selector mismatch and identify it from labels and endpoints before repairing it.', 'Only after the fix, review the troubleshooting commands you needed to look up.'],
    'A pod appears in the expected namespace, the final Service has a ready endpoint, and you can show before-and-after evidence.',
    'Which checks caught the mistake fastest? Which would you move earlier next time?', 'kube-labels', 'Use the selector examples to review the mismatch after your independent attempt.')
};

const plan = {
  title: 'CKAD', roadmap: milestones.map(item => ({ title: item.title })), milestones, daily_tasks: dailyTasks,
  mentoring: {
    curriculum: {
      version: 'CNCF CKAD v1.37', status: 'reviewed', checked_at: verified,
      references: [
        { title: 'Certified Kubernetes Application Developer (CKAD)', url: 'https://www.cncf.io/training/certification/ckad/' },
        { title: 'CNCF curriculum repository', url: 'https://github.com/cncf/curriculum' },
        { title: 'Certified Kubernetes Application Developer (CKAD) Exam Curriculum v1.37', url: curriculumUrl },
        { title: 'Linux Foundation CKAD exam FAQ', url: faqUrl },
        { title: 'Linux Foundation certification resources allowed', url: 'https://docs.linuxfoundation.org/tc-docs/certification/certification-resources-allowed#certified-kubernetes-administrator-cka-and-certified-kubernetes-application-developer-ckad' }
      ],
      exam: 'The Linux Foundation lists a two-hour remotely proctored practical exam, a 66% official pass score and Kubernetes v1.37 at the time of review. Scheduled lessons use separate learning thresholds. Check current platform rules, Kubernetes version and permitted in-exam resources before the mock and exam.',
      competencies: domains.flatMap(([domain, items]) => items.map(([id, title]) => ({ id, title, domain })))
    },
    weeks, assets: { resources, lessons }
  }
};

export const ckad = {
  matches: input => /\bCKAD\b|Certified Kubernetes Application Developer/i.test(input.goal)
    && /(?:senior|experienced|software engineer)/i.test(input.current_knowledge)
    && input.duration_days === 112 && input.time_budget_minutes === 60 && input.weekend_minutes >= 120,
  plan
};
