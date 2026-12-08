// 全局可变状态：所有模块共享同一份引用
// 只放「跨模块需要读写」的字段；纯局部变量仍留在各自模块里
export const S = {
  cur: null,          // 当前话题记录
  step: 0,            // 当前页
  allMode: false,     // 是否整图模式
  busy: false,        // 生成中
  quiz: null,         // 自测会话
  turnFocus: null,    // 追问高亮
  list: { cache: [], page: 0, mode: "topics", query: "" },
  courseCur: null,    // 当前课程
  cmdk: { items: [], sel: 0, topics: [] },
  badgeTimer: null,
  searchTimer: null,
};
