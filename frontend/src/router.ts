import { createRouter, createWebHistory } from "vue-router";
import { basePathFromURL, basePathHref } from "../../common/base-path";

import Layout from "./layouts/Layout.vue";
import Setup from "./pages/Setup.vue";
import Dashboard from "./pages/Dashboard.vue";
import DashboardHome from "./pages/DashboardHome.vue";
import AgentMaintenance from "./pages/AgentMaintenance.vue";
import Console from "./pages/Console.vue";
import Compose from "./pages/Compose.vue";
import ContainerTerminal from "./pages/ContainerTerminal.vue";
import ContainerLog from "./pages/ContainerLog.vue";
import ContainerInspect from "./pages/ContainerInspect.vue";
const UpdateHistory = () => import("./pages/UpdateHistory.vue");

const Settings = () => import("./pages/Settings.vue");

// Settings - Sub Pages
import Appearance from "./components/settings/Appearance.vue";
import General from "./components/settings/General.vue";
import Notifications from "./components/settings/Notifications.vue";
import Registries from "./components/settings/Registries.vue";
import Trash from "./components/settings/Trash.vue";
const Api = () => import("./components/settings/Api.vue");
const Security = () => import("./components/settings/Security.vue");
import About from "./components/settings/About.vue";
import MobileStackList from "./pages/MobileStackList.vue";

const routes = [
    {
        path: "/empty",
        component: Layout,
        children: [
            {
                path: "",
                component: Dashboard,
                children: [
                    {
                        name: "DashboardHome",
                        path: "/",
                        component: DashboardHome,
                        children: [
                            {
                                path: "/agent",
                                component: AgentMaintenance,
                            },
                            {
                                path: "/agent/:endpoint",
                                component: AgentMaintenance,
                            },
                            {
                                path: "/compose",
                                component: Compose,
                            },
                            {
                                path: "/compose/:stackName/:endpoint",
                                component: Compose,
                            },
                            {
                                path: "/compose/:stackName",
                                component: Compose,
                            },
                            {
                                path: "/terminal/:stackName/:serviceName/:type",
                                component: ContainerTerminal,
                                name: "containerTerminal",
                            },
                            {
                                path: "/terminal/:stackName/:serviceName/:type/:endpoint",
                                component: ContainerTerminal,
                                name: "containerTerminalEndpoint",
                            },
                            {
                                path: "/log/:stackName/:serviceName",
                                component: ContainerLog,
                                name: "containerLog",
                            },
                            {
                                path: "/log/:stackName/:serviceName/:endpoint",
                                component: ContainerLog,
                                name: "containerLogEndpoint",
                            },
                            {
                                path: "/inspect/:containerName",
                                component: ContainerInspect,
                                name: "containerInspect",
                            },
                            {
                                path: "/inspect/:containerName/:endpoint",
                                component: ContainerInspect,
                                name: "containerInspectEndpoint",
                            },
                        ]
                    },
                    {
                        path: "/stacks",
                        component: MobileStackList,
                    },
                    {
                        path: "/console",
                        component: Console,
                    },
                    {
                        path: "/console/:endpoint",
                        component: Console,
                    },
                    {
                        path: "/update-history",
                        component: UpdateHistory,
                    },
                    {
                        path: "/settings",
                        component: Settings,
                        children: [
                            {
                                path: "general",
                                component: General,
                            },
                            {
                                path: "appearance",
                                component: Appearance,
                            },
                            {
                                path: "notifications",
                                component: Notifications,
                            },
                            {
                                path: "registries",
                                component: Registries,
                            },
                            {
                                path: "trash",
                                component: Trash,
                            },
                            {
                                path: "api",
                                component: Api,
                            },
                            {
                                path: "security",
                                component: Security,
                            },
                            {
                                path: "about",
                                component: About,
                            },
                        ]
                    },
                ]
            },
        ]
    },
    {
        path: "/setup",
        component: Setup,
    },
];

export const router = createRouter({
    linkActiveClass: "active",
    // Taken from the <base> tag the server writes, so the same build works
    // whatever prefix Dockge is served under
    history: createWebHistory(basePathHref(basePathFromURL(document.baseURI))),
    routes,
});
