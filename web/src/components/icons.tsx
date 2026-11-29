import { forwardRef, type ComponentType, type SVGProps } from "react";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import {
  AlertCircleIcon as AlertCircleIconData,
  ArchiveIcon as ArchiveIconData,
  ArrowDownIcon as ArrowDownIconData,
  ArrowLeft as ArrowLeftData,
  ArrowLeftIcon as ArrowLeftIconData,
  ArrowRightIcon as ArrowRightIconData,
  ArrowUpIcon as ArrowUpIconData,
  ArrowUpRightIcon as ArrowUpRightIconData,
  BlocksIcon as BlocksIconData,
  BrainIcon as BrainIconData,
  CalendarClockIcon as CalendarClockIconData,
  CameraIcon as CameraIconData,
  CheckIcon as CheckIconData,
  ChevronDownIcon as ChevronDownIconData,
  ChevronLeftIcon as ChevronLeftIconData,
  ChevronRight as ChevronRightData,
  ChevronRightIcon as ChevronRightIconData,
  ChevronUpIcon as ChevronUpIconData,
  CircleAlert as CircleAlertData,
  CircleArrowDownIcon as CircleArrowDownIconData,
  CircleCheckIcon as CircleCheckIconData,
  CircleDashedIcon as CircleDashedIconData,
  CircleDotDashedIcon as CircleDotDashedIconData,
  CircleDotIcon as CircleDotIconData,
  PauseCircleIcon as CirclePauseData,
  CircleXIcon as CircleXIconData,
  ComputerIcon as ComputerIconData,
  Copy as CopyData,
  CopyIcon as CopyIconData,
  CpuIcon as CpuIconData,
  DownloadIcon as DownloadIconData,
  ExternalLink as ExternalLinkData,
  ExternalLinkIcon as ExternalLinkIconData,
  File as FileData,
  FileDiffIcon as FileDiffIconData,
  PlusMinusIcon as PlusMinusIconData,
  FastForwardIcon as FastForwardIconData,
  FilePenLineIcon as FilePenLineIconData,
  FileTextIcon as FileTextIconData,
  FlagIcon as FlagIconData,
  Folder as FolderData,
  FolderCodeIcon as FolderCodeIconData,
  FolderGit2Icon as FolderGit2IconData,
  FolderIcon as FolderIconData,
  GaugeIcon as GaugeIconData,
  GitBranch as GitBranchData,
  GitBranchIcon as GitBranchIconData,
  GitPullRequestIcon as GitPullRequestIconData,
  Pdf02Icon as Pdf02IconData,
  MinusSignIcon as MinusSignIconData,
  FileCodeIcon as FileCodeIconData,
  File01Icon as File01IconData,
  Xls01Icon as Xls01IconData,
  Doc01Icon as Doc01IconData,
  Ppt01Icon as Ppt01IconData,
  FileZipIcon as FileZipIconData,
  MusicNote01Icon as MusicNote01IconData,
  Video01Icon as Video01IconData,
  Csv01Icon as Csv01IconData,
  Image01Icon as Image01IconData,
  Txt01Icon as Txt01IconData,
  GitPullRequestClosedIcon as GitPullRequestClosedIconData,
  GitPullRequestDraftIcon as GitPullRequestDraftIconData,
  GitMergeIcon as GitMergeIconData,
  GitCommitIcon as GitCommitIconData,
  GlobeIcon as GlobeIconData,
  HandIcon as HandIconData,
  ImageIcon as ImageIconData,
  LaptopIcon as LaptopIconData,
  LayersIcon as LayersIconData,
  LayoutGridIcon as LayoutGridIconData,
  Link2 as Link2Data,
  ListChecksIcon as ListChecksIconData,
  ListTreeIcon as ListTreeIconData,
  LoaderCircleIcon as LoaderCircleIconData,
  Loading03Icon as Loading03IconData,
  LockIcon as LockIconData,
  LockOpenIcon as LockOpenIconData,
  Maximize2 as Maximize2Data,
  MessageCircleIcon as MessageCircleIconData,
  MessageQuestionIcon as MessageQuestionIconData,
  MessageSquarePlus as MessageSquarePlusData,
  MessageSquareTextIcon as MessageSquareTextIconData,
  MessagesSquareIcon as MessagesSquareIconData,
  Minimize2 as Minimize2Data,
  MonitorIcon as MonitorIconData,
  MoonIcon as MoonIconData,
  MoreHorizontalIcon as MoreHorizontalIconData,
  MousePointer2 as MousePointer2Data,
  MousePointerClickIcon as MousePointerClickIconData,
  NetworkIcon as NetworkIconData,
  NotebookPenIcon as NotebookPenIconData,
  PackageCheckIcon as PackageCheckIconData,
  PaletteIcon as PaletteIconData,
  PanelLeft as PanelLeftData,
  PanelLeftClose as PanelLeftCloseData,
  PanelRightCloseIcon as PanelRightCloseIconData,
  PanelRightOpenIcon as PanelRightOpenIconData,
  PaperclipIcon as PaperclipIconData,
  PauseIcon as PauseIconData,
  PenLineIcon as PenLineIconData,
  PlayIcon as PlayIconData,
  PlusIcon as PlusIconData,
  QrCodeIcon as QrCodeIconData,
  RefreshCw as RefreshCwData,
  RefreshCwIcon as RefreshCwIconData,
  ReplyIcon as ReplyIconData,
  RotateCwIcon as RotateCwIconData,
  ScrollTextIcon as ScrollTextIconData,
  SearchIcon as SearchIconData,
  SendIcon as SendIconData,
  ServerCogIcon as ServerCogIconData,
  ServerIcon as ServerIconData,
  Settings2 as Settings2Data,
  SettingsIcon as SettingsIconData,
  ShieldCheckIcon as ShieldCheckIconData,
  SlidersHorizontalIcon as SlidersHorizontalIconData,
  SmartphoneIcon as SmartphoneIconData,
  SmileIcon as SmileIconData,
  SparklesIcon as SparklesIconData,
  MaskTheater02Icon as MaskTheaterIconData,
  SquareIcon as SquareIconData,
  StarIcon as StarIconData,
  CloudIcon as CloudIconData,
  CloudRainIcon as CloudRainIconData,
  CloudSnowIcon as CloudSnowIconData,
  CloudFogIcon as CloudFogIconData,
  WindIcon as WindIconData,
  AirplaneIcon as AirplaneIconData,
  TruckIcon as TruckIconData,
  Mail01Icon as MailIconData,
  ChartLineIcon as ChartLineIconData,
  SunIcon as SunIconData,
  SunMoonIcon as SunMoonIconData,
  TelescopeIcon as TelescopeIconData,
  TerminalIcon as TerminalIconData,
  TextWrapIcon as TextWrapIconData,
  Trash2 as Trash2Data,
  TriangleAlertIcon as TriangleAlertIconData,
  Unlink2 as Unlink2Data,
  WrenchIcon as WrenchIconData,
  XIcon as XIconData,
  ZapIcon as ZapIconData,
  Ticket01Icon as TicketIconData,
  TrendingDownIcon as TrendingDownIconData,
  TrendingUpIcon as TrendingUpIconData,
} from "@hugeicons/core-free-icons";

export type IconComponent = ComponentType<
  SVGProps<SVGSVGElement> & { size?: number | string; absoluteStrokeWidth?: boolean }
>;

// Keep existing call sites and SVG refs while rendering Hugeicons' rounded stroke set everywhere.
function icon(data: IconSvgElement, name: string) {
  const Component = forwardRef<
    SVGSVGElement,
    SVGProps<SVGSVGElement> & { size?: number | string; absoluteStrokeWidth?: boolean }
  >(({ size = 16, strokeWidth = 1.75, ...props }, ref) => (
    <HugeiconsIcon
      ref={ref}
      icon={data}
      size={typeof size === "number" ? size : Number.parseFloat(size) || 16}
      strokeWidth={
        typeof strokeWidth === "number" ? strokeWidth : Number.parseFloat(strokeWidth) || 1.75
      }
      aria-hidden="true"
      {...props}
    />
  ));
  Component.displayName = name;
  return Component;
}

export const AlertCircleIcon = /* @__PURE__ */ icon(AlertCircleIconData, "AlertCircleIcon");
export const ArchiveIcon = /* @__PURE__ */ icon(ArchiveIconData, "ArchiveIcon");
export const ArrowDownIcon = /* @__PURE__ */ icon(ArrowDownIconData, "ArrowDownIcon");
export const ArrowLeft = /* @__PURE__ */ icon(ArrowLeftData, "ArrowLeft");
export const ArrowLeftIcon = /* @__PURE__ */ icon(ArrowLeftIconData, "ArrowLeftIcon");
export const ArrowRightIcon = /* @__PURE__ */ icon(ArrowRightIconData, "ArrowRightIcon");
export const ArrowUpIcon = /* @__PURE__ */ icon(ArrowUpIconData, "ArrowUpIcon");
export const ArrowUpRightIcon = /* @__PURE__ */ icon(ArrowUpRightIconData, "ArrowUpRightIcon");
export const BlocksIcon = /* @__PURE__ */ icon(BlocksIconData, "BlocksIcon");
export const BrainIcon = /* @__PURE__ */ icon(BrainIconData, "BrainIcon");
export const CalendarClockIcon = /* @__PURE__ */ icon(CalendarClockIconData, "CalendarClockIcon");
export const CameraIcon = /* @__PURE__ */ icon(CameraIconData, "CameraIcon");
export const CheckIcon = /* @__PURE__ */ icon(CheckIconData, "CheckIcon");
export const ChevronDownIcon = /* @__PURE__ */ icon(ChevronDownIconData, "ChevronDownIcon");
export const ChevronLeftIcon = /* @__PURE__ */ icon(ChevronLeftIconData, "ChevronLeftIcon");
export const ChevronRight = /* @__PURE__ */ icon(ChevronRightData, "ChevronRight");
export const ChevronRightIcon = /* @__PURE__ */ icon(ChevronRightIconData, "ChevronRightIcon");
export const ChevronUpIcon = /* @__PURE__ */ icon(ChevronUpIconData, "ChevronUpIcon");
export const CircleAlertIcon = /* @__PURE__ */ icon(CircleAlertData, "CircleAlertIcon");
export const CircleArrowDownIcon = /* @__PURE__ */ icon(
  CircleArrowDownIconData,
  "CircleArrowDownIcon",
);
export const CircleCheckIcon = /* @__PURE__ */ icon(CircleCheckIconData, "CircleCheckIcon");
export const CircleDashedIcon = /* @__PURE__ */ icon(CircleDashedIconData, "CircleDashedIcon");
export const CircleDotDashedIcon = /* @__PURE__ */ icon(
  CircleDotDashedIconData,
  "CircleDotDashedIcon",
);
export const CircleDotIcon = /* @__PURE__ */ icon(CircleDotIconData, "CircleDotIcon");
export const CirclePauseIcon = /* @__PURE__ */ icon(CirclePauseData, "CirclePauseIcon");
export const CircleXIcon = /* @__PURE__ */ icon(CircleXIconData, "CircleXIcon");
export const ComputerIcon = /* @__PURE__ */ icon(ComputerIconData, "ComputerIcon");
export const Copy = /* @__PURE__ */ icon(CopyData, "Copy");
export const CopyIcon = /* @__PURE__ */ icon(CopyIconData, "CopyIcon");
export const CpuIcon = /* @__PURE__ */ icon(CpuIconData, "CpuIcon");
export const DownloadIcon = /* @__PURE__ */ icon(DownloadIconData, "DownloadIcon");
export const ExternalLink = /* @__PURE__ */ icon(ExternalLinkData, "ExternalLink");
export const ExternalLinkIcon = /* @__PURE__ */ icon(ExternalLinkIconData, "ExternalLinkIcon");
export const File = /* @__PURE__ */ icon(FileData, "File");
export const PlusMinusIcon = /* @__PURE__ */ icon(PlusMinusIconData, "PlusMinusIcon");
export const FastForwardIcon = /* @__PURE__ */ icon(FastForwardIconData, "FastForwardIcon");
export const FileDiffIcon = /* @__PURE__ */ icon(FileDiffIconData, "FileDiffIcon");
export const FilePenLineIcon = /* @__PURE__ */ icon(FilePenLineIconData, "FilePenLineIcon");
export const FileTextIcon = /* @__PURE__ */ icon(FileTextIconData, "FileTextIcon");
export const FlagIcon = /* @__PURE__ */ icon(FlagIconData, "FlagIcon");
export const Folder = /* @__PURE__ */ icon(FolderData, "Folder");
export const FolderCodeIcon = /* @__PURE__ */ icon(FolderCodeIconData, "FolderCodeIcon");
export const FolderGit2Icon = /* @__PURE__ */ icon(FolderGit2IconData, "FolderGit2Icon");
export const FolderIcon = /* @__PURE__ */ icon(FolderIconData, "FolderIcon");
export const GaugeIcon = /* @__PURE__ */ icon(GaugeIconData, "GaugeIcon");
export const GitBranch = /* @__PURE__ */ icon(GitBranchData, "GitBranch");
export const GitBranchIcon = /* @__PURE__ */ icon(GitBranchIconData, "GitBranchIcon");
export const GitPullRequestIcon = /* @__PURE__ */ icon(
  GitPullRequestIconData,
  "GitPullRequestIcon",
);
export const GitPullRequestClosedIcon = /* @__PURE__ */ icon(
  GitPullRequestClosedIconData,
  "GitPullRequestClosedIcon",
);
export const GitPullRequestDraftIcon = /* @__PURE__ */ icon(
  GitPullRequestDraftIconData,
  "GitPullRequestDraftIcon",
);
export const GitMergeIcon = /* @__PURE__ */ icon(GitMergeIconData, "GitMergeIcon");
export const GitCommitIcon = /* @__PURE__ */ icon(GitCommitIconData, "GitCommitIcon");
export const MinusIcon = /* @__PURE__ */ icon(MinusSignIconData, "MinusIcon");
export const Pdf02Icon = /* @__PURE__ */ icon(Pdf02IconData, "Pdf02Icon");
export const FileCodeIcon = /* @__PURE__ */ icon(FileCodeIconData, "FileCodeIcon");
export const File01Icon = /* @__PURE__ */ icon(File01IconData, "File01Icon");
export const Xls01Icon = /* @__PURE__ */ icon(Xls01IconData, "Xls01Icon");
export const Doc01Icon = /* @__PURE__ */ icon(Doc01IconData, "Doc01Icon");
export const Ppt01Icon = /* @__PURE__ */ icon(Ppt01IconData, "Ppt01Icon");
export const FileZipIcon = /* @__PURE__ */ icon(FileZipIconData, "FileZipIcon");
export const MusicNote01Icon = /* @__PURE__ */ icon(MusicNote01IconData, "MusicNote01Icon");
export const Video01Icon = /* @__PURE__ */ icon(Video01IconData, "Video01Icon");
export const Csv01Icon = /* @__PURE__ */ icon(Csv01IconData, "Csv01Icon");
export const Image01Icon = /* @__PURE__ */ icon(Image01IconData, "Image01Icon");
export const Txt01Icon = /* @__PURE__ */ icon(Txt01IconData, "Txt01Icon");
export const GlobeIcon = /* @__PURE__ */ icon(GlobeIconData, "GlobeIcon");
export const HandIcon = /* @__PURE__ */ icon(HandIconData, "HandIcon");
export const ImageIcon = /* @__PURE__ */ icon(ImageIconData, "ImageIcon");
export const LaptopIcon = /* @__PURE__ */ icon(LaptopIconData, "LaptopIcon");
export const LayersIcon = /* @__PURE__ */ icon(LayersIconData, "LayersIcon");
export const LayoutGridIcon = /* @__PURE__ */ icon(LayoutGridIconData, "LayoutGridIcon");
export const Link2Icon = /* @__PURE__ */ icon(Link2Data, "Link2Icon");
export const ListChecksIcon = /* @__PURE__ */ icon(ListChecksIconData, "ListChecksIcon");
export const ListTreeIcon = /* @__PURE__ */ icon(ListTreeIconData, "ListTreeIcon");
export const Loader2Icon = /* @__PURE__ */ icon(Loading03IconData, "Loader2Icon");
export const LoaderCircleIcon = /* @__PURE__ */ icon(LoaderCircleIconData, "LoaderCircleIcon");
export const LockIcon = /* @__PURE__ */ icon(LockIconData, "LockIcon");
export const LockOpenIcon = /* @__PURE__ */ icon(LockOpenIconData, "LockOpenIcon");
export const Maximize2Icon = /* @__PURE__ */ icon(Maximize2Data, "Maximize2Icon");
export const MessageCircleIcon = /* @__PURE__ */ icon(MessageCircleIconData, "MessageCircleIcon");
export const MessageCircleQuestionIcon = /* @__PURE__ */ icon(
  MessageQuestionIconData,
  "MessageCircleQuestionIcon",
);
export const MessageSquarePlus = /* @__PURE__ */ icon(MessageSquarePlusData, "MessageSquarePlus");
export const MessageSquareTextIcon = /* @__PURE__ */ icon(
  MessageSquareTextIconData,
  "MessageSquareTextIcon",
);
export const MessagesSquareIcon = /* @__PURE__ */ icon(
  MessagesSquareIconData,
  "MessagesSquareIcon",
);
export const Minimize2Icon = /* @__PURE__ */ icon(Minimize2Data, "Minimize2Icon");
export const MonitorIcon = /* @__PURE__ */ icon(MonitorIconData, "MonitorIcon");
export const MoonIcon = /* @__PURE__ */ icon(MoonIconData, "MoonIcon");
export const MoreHorizontalIcon = /* @__PURE__ */ icon(
  MoreHorizontalIconData,
  "MoreHorizontalIcon",
);
export const MousePointer2Icon = /* @__PURE__ */ icon(MousePointer2Data, "MousePointer2Icon");
export const MousePointerClickIcon = /* @__PURE__ */ icon(
  MousePointerClickIconData,
  "MousePointerClickIcon",
);
export const NetworkIcon = /* @__PURE__ */ icon(NetworkIconData, "NetworkIcon");
export const NotebookPenIcon = /* @__PURE__ */ icon(NotebookPenIconData, "NotebookPenIcon");
export const PackageCheckIcon = /* @__PURE__ */ icon(PackageCheckIconData, "PackageCheckIcon");
export const PaletteIcon = /* @__PURE__ */ icon(PaletteIconData, "PaletteIcon");
export const PanelLeft = /* @__PURE__ */ icon(PanelLeftData, "PanelLeft");
export const PanelLeftClose = /* @__PURE__ */ icon(PanelLeftCloseData, "PanelLeftClose");
export const PanelRightCloseIcon = /* @__PURE__ */ icon(
  PanelRightCloseIconData,
  "PanelRightCloseIcon",
);
export const PanelRightOpenIcon = /* @__PURE__ */ icon(
  PanelRightOpenIconData,
  "PanelRightOpenIcon",
);
export const PaperclipIcon = /* @__PURE__ */ icon(PaperclipIconData, "PaperclipIcon");
export const PauseIcon = /* @__PURE__ */ icon(PauseIconData, "PauseIcon");
export const PenLineIcon = /* @__PURE__ */ icon(PenLineIconData, "PenLineIcon");
export const PlayIcon = /* @__PURE__ */ icon(PlayIconData, "PlayIcon");
export const PlusIcon = /* @__PURE__ */ icon(PlusIconData, "PlusIcon");
export const QrCodeIcon = /* @__PURE__ */ icon(QrCodeIconData, "QrCodeIcon");
export const RefreshCw = /* @__PURE__ */ icon(RefreshCwData, "RefreshCw");
export const RefreshCwIcon = /* @__PURE__ */ icon(RefreshCwIconData, "RefreshCwIcon");
export const ReplyIcon = /* @__PURE__ */ icon(ReplyIconData, "ReplyIcon");
export const TicketIcon = /* @__PURE__ */ icon(TicketIconData, "TicketIcon");
export const TrendingDownIcon = /* @__PURE__ */ icon(TrendingDownIconData, "TrendingDownIcon");
export const TrendingUpIcon = /* @__PURE__ */ icon(TrendingUpIconData, "TrendingUpIcon");
export const RotateCwIcon = /* @__PURE__ */ icon(RotateCwIconData, "RotateCwIcon");
export const ScrollTextIcon = /* @__PURE__ */ icon(ScrollTextIconData, "ScrollTextIcon");
export const SearchIcon = /* @__PURE__ */ icon(SearchIconData, "SearchIcon");
export const SendIcon = /* @__PURE__ */ icon(SendIconData, "SendIcon");
export const ServerCogIcon = /* @__PURE__ */ icon(ServerCogIconData, "ServerCogIcon");
export const ServerIcon = /* @__PURE__ */ icon(ServerIconData, "ServerIcon");
export const Settings2Icon = /* @__PURE__ */ icon(Settings2Data, "Settings2Icon");
export const SettingsIcon = /* @__PURE__ */ icon(SettingsIconData, "SettingsIcon");
export const ShieldCheckIcon = /* @__PURE__ */ icon(ShieldCheckIconData, "ShieldCheckIcon");
export const SlidersHorizontalIcon = /* @__PURE__ */ icon(
  SlidersHorizontalIconData,
  "SlidersHorizontalIcon",
);
export const SmartphoneIcon = /* @__PURE__ */ icon(SmartphoneIconData, "SmartphoneIcon");
export const SmileIcon = /* @__PURE__ */ icon(SmileIconData, "SmileIcon");
export const SparklesIcon = /* @__PURE__ */ icon(SparklesIconData, "SparklesIcon");
export const MaskTheaterIcon = /* @__PURE__ */ icon(MaskTheaterIconData, "MaskTheaterIcon");
export const SquareIcon = /* @__PURE__ */ icon(SquareIconData, "SquareIcon");
export const StarIcon = /* @__PURE__ */ icon(StarIconData, "StarIcon");
export const SunIcon = /* @__PURE__ */ icon(SunIconData, "SunIcon");
export const SunMoonIcon = /* @__PURE__ */ icon(SunMoonIconData, "SunMoonIcon");
export const TelescopeIcon = /* @__PURE__ */ icon(TelescopeIconData, "TelescopeIcon");
export const TerminalIcon = /* @__PURE__ */ icon(TerminalIconData, "TerminalIcon");
export const Trash2Icon = /* @__PURE__ */ icon(Trash2Data, "Trash2Icon");
export const TriangleAlertIcon = /* @__PURE__ */ icon(TriangleAlertIconData, "TriangleAlertIcon");
export const Unlink2Icon = /* @__PURE__ */ icon(Unlink2Data, "Unlink2Icon");
export const WrapText = /* @__PURE__ */ icon(TextWrapIconData, "WrapText");
export const WrapTextIcon = /* @__PURE__ */ icon(TextWrapIconData, "WrapTextIcon");
export const WrenchIcon = /* @__PURE__ */ icon(WrenchIconData, "WrenchIcon");
export const XIcon = /* @__PURE__ */ icon(XIconData, "XIcon");
export const ZapIcon = /* @__PURE__ */ icon(ZapIconData, "ZapIcon");

export const CloudIcon = /* @__PURE__ */ icon(CloudIconData, "CloudIcon");
export const CloudRainIcon = /* @__PURE__ */ icon(CloudRainIconData, "CloudRainIcon");
export const CloudSnowIcon = /* @__PURE__ */ icon(CloudSnowIconData, "CloudSnowIcon");
export const CloudFogIcon = /* @__PURE__ */ icon(CloudFogIconData, "CloudFogIcon");
export const WindIcon = /* @__PURE__ */ icon(WindIconData, "WindIcon");
export const AirplaneIcon = /* @__PURE__ */ icon(AirplaneIconData, "AirplaneIcon");
export const TruckIcon = /* @__PURE__ */ icon(TruckIconData, "TruckIcon");
export const MailIcon = /* @__PURE__ */ icon(MailIconData, "MailIcon");
export const ChartLineIcon = /* @__PURE__ */ icon(ChartLineIconData, "ChartLineIcon");
