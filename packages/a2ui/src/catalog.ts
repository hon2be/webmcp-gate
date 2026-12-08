/**
 * The A2UI v1.0 **basic catalog**, as data: which components exist, what each one requires and accepts.
 * Taken from `catalogs/basic/v1/catalog.json` of the spec. The validator and the agent guide read this one table.
 */

export const BASIC_CATALOG_ID = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";

export interface ComponentSpec {
    /** Properties the component must have (besides `id` and `component`). */
    required: readonly string[];
    /** Every property the catalog defines for it. Anything else except `@…` keys is refused. */
    props: readonly string[];
    /** Properties holding the id of one child component. */
    single?: readonly string[];
    /** Properties holding a {@link ChildList}. */
    list?: readonly string[];
    /** Allowed values of the enum-like properties (a binding or a call may stand in for a literal where the spec allows). */
    enums?: Readonly<Record<string, readonly string[]>>;
}

const CHECKABLE = "@checks";

export const BASIC_COMPONENTS: Readonly<Record<string, ComponentSpec>> = {
    Text: { required: ["text"], props: ["text", "variant", "weight"], enums: { variant: ["caption", "body"] } },
    Image: {
        required: ["url"], props: ["url", "description", "fit", "variant", "weight"],
        enums: { fit: ["contain", "cover", "fill", "none", "scaleDown"], variant: ["icon", "avatar", "smallFeature", "mediumFeature", "largeFeature", "header"] },
    },
    Icon: { required: ["name"], props: ["name", "weight"] },
    Video: { required: ["url"], props: ["url", "posterUrl", "weight"] },
    AudioPlayer: { required: ["url"], props: ["url", "description", "weight"] },
    Row: {
        required: ["children"], props: ["children", "justify", "align", "weight"], list: ["children"],
        enums: { justify: ["center", "end", "spaceAround", "spaceBetween", "spaceEvenly", "start", "stretch"], align: ["start", "center", "end", "stretch"] },
    },
    Column: {
        required: ["children"], props: ["children", "justify", "align", "weight"], list: ["children"],
        enums: { justify: ["start", "center", "end", "spaceBetween", "spaceAround", "spaceEvenly", "stretch"], align: ["center", "end", "start", "stretch"] },
    },
    List: {
        required: ["children"], props: ["children", "direction", "align", "weight"], list: ["children"],
        enums: { direction: ["vertical", "horizontal"], align: ["start", "center", "end", "stretch"] },
    },
    Card: { required: ["child"], props: ["child", "weight"], single: ["child"] },
    Tabs: { required: ["tabs"], props: ["tabs", "weight"] },
    Modal: { required: ["trigger", "content"], props: ["trigger", "content", "weight"], single: ["trigger", "content"] },
    Divider: { required: [], props: ["axis", "weight"], enums: { axis: ["horizontal", "vertical"] } },
    Button: {
        required: ["child", "action"], props: [CHECKABLE, "child", "variant", "action", "weight"], single: ["child"],
        enums: { variant: ["default", "primary", "borderless"] },
    },
    TextField: {
        required: ["label", "value"], props: [CHECKABLE, "label", "value", "placeholder", "variant", "weight"],
        enums: { variant: ["longText", "number", "shortText", "obscured"] },
    },
    CheckBox: { required: ["label", "value"], props: [CHECKABLE, "label", "value", "weight"] },
    ChoicePicker: {
        required: ["options", "value"], props: [CHECKABLE, "label", "variant", "options", "value", "displayStyle", "filterable", "weight"],
        enums: { variant: ["multipleSelection", "mutuallyExclusive"], displayStyle: ["checkbox", "chips"] },
    },
    Slider: { required: ["value", "max"], props: [CHECKABLE, "label", "min", "max", "value", "steps", "weight"] },
    DateTimeInput: { required: ["value"], props: [CHECKABLE, "value", "enableDate", "enableTime", "min", "max", "label", "weight"] },
};

/** Icon names the basic catalog defines. */
export const BASIC_ICONS: readonly string[] = [
    "accountCircle", "add", "arrowBack", "arrowForward", "attachFile", "calendarToday", "call", "camera", "check", "close", "delete", "download", "edit", "event",
    "error", "fastForward", "favorite", "favoriteOff", "folder", "help", "home", "info", "locationOn", "lock", "lockOpen", "mail", "menu", "moreVert", "moreHoriz",
    "notificationsOff", "notifications", "pause", "payment", "person", "phone", "photo", "play", "print", "refresh", "rewind", "search", "send", "settings", "share",
    "shoppingCart", "skipNext", "skipPrevious", "star", "starHalf", "starOff", "stop", "upload", "visibility", "visibilityOff", "volumeDown", "volumeMute", "volumeOff",
    "volumeUp", "warning",
];

/** Functions the basic catalog defines. */
export const BASIC_FUNCTIONS: readonly string[] = [
    "required", "regex", "length", "numeric", "email", "formatString", "formatNumber", "formatCurrency", "formatDate", "pluralize", "openUrl", "and", "or", "not",
];

/**
 * What an agent needs to know to write a surface, in as few words as possible. It goes into the tool description,
 * so it is on every request: keep it short, the renderer's `a2ui.describe` has the full list.
 */
export const AGENT_GUIDE = [
    "Messages are a JSON array. Each has \"version\":\"1.0\" and one of createSurface, updateComponents, updateDataModel, deleteSurface.",
    "createSurface {surfaceId, catalogId, components, dataModel, sendDataModel}. A surface needs a component with id \"root\". surfaceId is never reused: send deleteSurface first to replace one.",
    "Components are a flat list: {id, component, ...props}. Children are referenced by id, never nested: Row/Column/List \"children\":[ids] or {componentId, path} (a template repeated for each item of the list at path); Card \"child\"; Button \"child\" + \"action\"; Modal \"trigger\" + \"content\"; Tabs \"tabs\":[{title, child}].",
    "Components: Text Image Icon Video AudioPlayer Row Column List Card Tabs Modal Divider Button TextField CheckBox ChoicePicker Slider DateTimeInput.",
    "Data binding: any value may be {\"@path\":\"/a/b\"} (JSON Pointer into the surface's dataModel; inside a list template a path without a leading / is relative to the item). Inputs write back to the path they are bound to.",
    "Function: {\"@call\":\"formatString\",\"args\":{\"value\":\"Hello ${/user/name}\"}}. Also formatNumber formatCurrency formatDate pluralize required regex length numeric email and or not openUrl. There is no + operator, use formatString.",
    "Button action: {\"event\":{\"name\":\"submit\",\"context\":{\"email\":{\"@path\":\"/form/email\"}}}}. When the user presses it, call a2ui_events to read it. Validation: \"@checks\":[{\"condition\":{\"@call\":\"required\",\"args\":{\"value\":{\"@path\":\"/form/email\"}}},\"message\":\"Required\"}].",
].join("\n");
