// Flutter fixture apps. Each answer key is written by hand from these files, in flutter-app.test.ts.
const dart = (...lines: string[]) => lines.join('\n') + '\n'

/** Navigator, named routes, Firestore, shared_preferences and http. */
export const navigatorApp: Record<string, string> = {
  'pubspec.yaml': dart('name: demo', 'dependencies:', '  flutter:', '    sdk: flutter', '  cloud_firestore: ^5.0.0', '  shared_preferences: ^2.0.0', '  http: ^1.0.0', '  flutter_bloc: ^8.0.0'),
  'lib/routes.dart': dart('class Routes {', "  static const detail = '/detail';", '}'),
  'lib/main.dart': dart(
    "import 'package:flutter/material.dart';",
    "import 'routes.dart';",
    "import 'screens/home.dart';",
    "import 'screens/detail.dart';",
    "import 'screens/settings.dart';",
    'void main() => runApp(const App());',
    'class App extends StatelessWidget {',
    '  const App({super.key});',
    '  @override',
    '  Widget build(BuildContext context) {',
    '    return MaterialApp(',
    '      home: const HomeScreen(),',
    '      routes: {',
    '        Routes.detail: (context) => const DetailScreen(),',
    "        '/settings': (context) => const SettingsScreen(),",
    '      },',
    '    );',
    '  }',
    '}'),
  'lib/widgets/tile.dart': dart(
    "import 'package:flutter/material.dart';",
    "import '../screens/about.dart';",
    'class Tile extends StatelessWidget {',
    '  const Tile({super.key});',
    '  @override',
    '  Widget build(BuildContext context) {',
    '    return ListTile(title: const Text("About"), onTap: () {',
    '      Navigator.push(context, MaterialPageRoute(builder: (_) => const AboutScreen()));',
    '    });',
    '  }',
    '}'),
  'lib/screens/about.dart': dart(
    "import 'package:flutter/material.dart';",
    'class AboutScreen extends StatelessWidget {',
    '  const AboutScreen({super.key});',
    '  @override',
    '  Widget build(BuildContext context) => const Text("About");',
    '}'),
  'lib/screens/home.dart': dart(
    "import 'package:flutter/material.dart';",
    "import 'package:cloud_firestore/cloud_firestore.dart';",
    "import 'package:flutter_bloc/flutter_bloc.dart';",
    "import 'package:http/http.dart' as http;",
    "import 'package:shared_preferences/shared_preferences.dart';",
    "import '../routes.dart';",
    "import '../widgets/tile.dart';",
    "import 'detail.dart';",
    'class HomeScreen extends StatefulWidget {',
    '  const HomeScreen({super.key});',
    '  @override',
    '  State<HomeScreen> createState() => _HomeState();',
    '}',
    'class _HomeState extends State<HomeScreen> {',
    '  final db = FirebaseFirestore.instance;',
    '  @override',
    '  void initState() {',
    '    super.initState();',
    "    db.collection('posts').get();",
    '  }',
    '  Future<void> _save() async {',
    "    await FirebaseFirestore.instance.collection('likes').add({'at': 1});",
    '    Navigator.pushNamed(context, Routes.detail);',
    '  }',
    '  void _jump(String name) {',
    '    Navigator.pushNamed(context, name);',
    '  }',
    '  Future<void> _remember() async {',
    '    final prefs = await SharedPreferences.getInstance();',
    "    await prefs.setString('seen', 'yes');",
    '  }',
    '  Future<void> _sync() async {',
    "    await http.get(Uri.parse('https://example.com/feed'));",
    '  }',
    '  @override',
    '  Widget build(BuildContext context) {',
    '    return Scaffold(',
    '      body: Column(children: [',
    '        StreamBuilder(',
    "          stream: db.collection('comments').snapshots(),",
    '          builder: (context, snapshot) => const Text("c"),',
    '        ),',
    '        const Tile(),',
    '        ElevatedButton(onPressed: _save, child: const Text("Save")),',
    '        TextButton(',
    '          onPressed: () {',
    '            Navigator.of(context).push(MaterialPageRoute(builder: (_) => const DetailScreen()));',
    '          },',
    '          child: Text("Open"),',
    '        ),',
    "        TextButton(onPressed: () => _jump('/settings'), child: const Text('Jump')),",
    '        TextButton(onPressed: _remember, child: const Text("Remember")),',
    '        TextButton(onPressed: _sync, child: const Text("Sync")),',
    '        TextButton(onPressed: () { context.read<CartBloc>().add(Added()); }, child: const Text("Add")),',
    '      ]),',
    '    );',
    '  }',
    '}'),
  'lib/screens/detail.dart': dart(
    "import 'package:flutter/material.dart';",
    "import 'package:cloud_firestore/cloud_firestore.dart';",
    'class DetailScreen extends StatelessWidget {',
    '  const DetailScreen({super.key});',
    '  Future<void> _remove() async {',
    "    await FirebaseFirestore.instance.collection('posts').doc('p1').delete();",
    '    Navigator.pop(context);',
    '  }',
    '  @override',
    '  Widget build(BuildContext context) {',
    '    return FutureBuilder(',
    "      future: FirebaseFirestore.instance.collection('posts').doc('p1').get(),",
    '      builder: (context, snapshot) => IconButton(onPressed: _remove, icon: const Icon(Icons.delete)),',
    '    );',
    '  }',
    '}'),
  'lib/screens/settings.dart': dart(
    "import 'package:flutter/material.dart';",
    "import 'package:shared_preferences/shared_preferences.dart';",
    'class SettingsScreen extends StatefulWidget {',
    '  const SettingsScreen({super.key});',
    '  @override',
    '  State<SettingsScreen> createState() => _SettingsState();',
    '}',
    'class _SettingsState extends State<SettingsScreen> {',
    '  late SharedPreferences prefs;',
    '  void _toggle(bool value) {',
    "    prefs.setBool('dark', value);",
    '    setState(() {});',
    '  }',
    '  @override',
    '  Widget build(BuildContext context) => Switch(value: true, onChanged: _toggle);',
    '}'),
}

/** go_router and Supabase. */
export const goRouterApp: Record<string, string> = {
  'pubspec.yaml': dart('name: demo', 'dependencies:', '  flutter:', '    sdk: flutter', '  go_router: ^14.0.0', '  supabase_flutter: ^2.0.0'),
  'lib/supabase.dart': dart("import 'package:supabase_flutter/supabase_flutter.dart';", 'final supabase = Supabase.instance.client;'),
  'lib/main.dart': dart(
    "import 'package:flutter/material.dart';",
    "import 'package:go_router/go_router.dart';",
    "import 'screens/feed.dart';",
    "import 'screens/post.dart';",
    "import 'screens/login.dart';",
    'final router = GoRouter(routes: [',
    "  GoRoute(path: '/', builder: (c, s) => const FeedScreen(), routes: [",
    "    GoRoute(path: 'post/:id', name: 'post', builder: (c, s) => PostScreen(id: s.pathParameters['id']!)),",
    '  ]),',
    "  GoRoute(path: '/login', builder: (c, s) => const LoginScreen()),",
    ']);',
    'void main() => runApp(MaterialApp.router(routerConfig: router));'),
  'lib/screens/feed.dart': dart(
    "import 'package:flutter/material.dart';",
    "import 'package:go_router/go_router.dart';",
    "import '../supabase.dart';",
    'class FeedScreen extends StatefulWidget {',
    '  const FeedScreen({super.key});',
    '  @override',
    '  State<FeedScreen> createState() => _FeedState();',
    '}',
    'class _FeedState extends State<FeedScreen> {',
    '  @override',
    '  void initState() {',
    '    super.initState();',
    "    supabase.from('posts').select();",
    '  }',
    '  Future<void> _like(String id) async {',
    "    await supabase.from('likes').insert({'post': id});",
    '  }',
    '  Future<void> _bump() async {',
    "    await supabase.rpc('bump');",
    '  }',
    '  void _go(String path) {',
    '    context.push(path);',
    '  }',
    '  @override',
    '  Widget build(BuildContext context) {',
    '    return Column(children: [',
    "      TextButton(onPressed: () => context.go('/post/7'), child: const Text('Open post')),",
    "      TextButton(onPressed: () => context.goNamed('post', pathParameters: {'id': '9'}), child: const Text('Open nine')),",
    "      TextButton(onPressed: () => context.push('/login'), child: const Text('Log in')),",
    "      TextButton(onPressed: () => _like('1'), child: const Text('Like')),",
    '      TextButton(onPressed: _bump, child: const Text("Bump")),',
    "      TextButton(onPressed: () => _go('/x'), child: const Text('Go')),",
    '    ]);',
    '  }',
    '}'),
  'lib/screens/post.dart': dart(
    "import 'package:flutter/material.dart';",
    "import 'package:go_router/go_router.dart';",
    "import '../supabase.dart';",
    'class PostScreen extends StatelessWidget {',
    '  const PostScreen({super.key, required this.id});',
    '  final String id;',
    '  Future<void> _delete() async {',
    "    await supabase.from('posts').delete().eq('id', id);",
    "    context.go('/');",
    '  }',
    '  @override',
    '  Widget build(BuildContext context) => IconButton(onPressed: _delete, icon: const Icon(Icons.delete));',
    '}'),
  'lib/screens/login.dart': dart(
    "import 'package:flutter/material.dart';",
    "import '../supabase.dart';",
    'class LoginScreen extends StatelessWidget {',
    '  const LoginScreen({super.key});',
    '  Future<void> _signIn() async {',
    "    await supabase.auth.signInWithPassword(email: 'a', password: 'b');",
    '  }',
    '  @override',
    '  Widget build(BuildContext context) => ElevatedButton(onPressed: _signIn, child: const Text("In"));',
    '}'),
}

/** auto_route, Dio and shared_preferences. */
export const autoRouteApp: Record<string, string> = {
  'pubspec.yaml': dart('name: demo', 'dependencies:', '  flutter:', '    sdk: flutter', '  auto_route: ^9.0.0', '  dio: ^5.0.0', '  shared_preferences: ^2.0.0'),
  'lib/router/app_router.dart': dart(
    "import 'package:auto_route/auto_route.dart';",
    "import '../pages/home.dart';",
    "import '../pages/profile.dart';",
    '@AutoRouterConfig()',
    'class AppRouter extends RootStackRouter {',
    '  @override',
    '  List<AutoRoute> get routes => [',
    "    AutoRoute(page: HomeRoute.page, path: '/', initial: true),",
    "    AutoRoute(page: ProfileRoute.page, path: '/profile'),",
    '  ];',
    '}'),
  'lib/pages/home.dart': dart(
    "import 'package:auto_route/auto_route.dart';",
    "import 'package:dio/dio.dart';",
    "import 'package:flutter/material.dart';",
    "import '../router/app_router.dart';",
    '@RoutePage()',
    'class HomePage extends StatelessWidget {',
    '  HomePage({super.key});',
    '  final dio = Dio();',
    '  Future<void> _load() async {',
    "    await dio.get('/items');",
    '  }',
    '  @override',
    '  Widget build(BuildContext context) {',
    '    return Column(children: [',
    "      TextButton(onPressed: () => context.router.push(const ProfileRoute()), child: const Text('Profile')),",
    "      TextButton(onPressed: () => AutoRouter.of(context).push(ProfileRoute()), child: const Text('Again')),",
    '      TextButton(onPressed: _load, child: const Text("Load")),',
    '      TextButton(onPressed: () { final next = pick(); context.router.push(next); }, child: const Text("Pick")),',
    '    ]);',
    '  }',
    '}'),
  'lib/pages/profile.dart': dart(
    "import 'package:auto_route/auto_route.dart';",
    "import 'package:flutter/material.dart';",
    "import 'package:shared_preferences/shared_preferences.dart';",
    "import '../router/app_router.dart';",
    '@RoutePage()',
    'class ProfilePage extends StatelessWidget {',
    '  const ProfilePage({super.key});',
    '  Future<void> _logout() async {',
    '    final prefs = await SharedPreferences.getInstance();',
    "    await prefs.remove('token');",
    '    context.router.replaceAll([const HomeRoute()]);',
    '  }',
    '  @override',
    '  Widget build(BuildContext context) => TextButton(onPressed: _logout, child: const Text("Out"));',
    '}'),
}

/** Shapes that broke on real apps: generic builders, long closures, same-named classes, getters, run-time paths and bad syntax. */
export const quirkApp: Record<string, string> = {
  'pubspec.yaml': 'name: quirk\ndependencies:\n  flutter:\n    sdk: flutter\n  cloud_firestore: ^4.0.0\n',
  'lib/main.dart': `import 'package:flutter/material.dart';
import 'package:quirk/a/a_screen.dart';
import 'package:quirk/b/b_screen.dart';
import 'package:quirk/broken.dart';

void main() => runApp(MaterialApp(routes: {'/a': (c) => AScreen(), '/b': (c) => BScreen(), '/x': (c) => BrokenScreen()}, home: AScreen()));
`,
  'lib/db.dart': `import 'package:cloud_firestore/cloud_firestore.dart';

class Db {
  static const String items = 'items';
  FirebaseFirestore _store;
  FirebaseFirestore get firestore {
    if (_store == null) { _store = FirebaseFirestore.instance; }
    return _store;
  }

  Future<int> count(String id) async {
    final snapshot = await firestore.collection(items).doc(id).get();
    return 1;
  }

  Future<void> rename(String id) async {
    await firestore.collection(items).doc(id).update({'a': 1});
  }

  Future<void> search(bool mine, String text) async {
    Query query;
    if (mine) { query = firestore.collection('mine'); } else { query = firestore.collection('all'); }
    await query.get();
  }
}
`,
  'lib/a/a_screen.dart': `import 'package:flutter/material.dart';
import 'package:quirk/db.dart';
import 'body.dart';

class AScreen extends StatelessWidget {
  Widget build(BuildContext context) {
    return FutureBuilder<int>(future: Db().count('x'), builder: (c, s) => Body());
  }
}
`,
  'lib/a/body.dart': `import 'package:flutter/material.dart';
import 'package:quirk/db.dart';

class Body extends StatelessWidget {
  Future<void> refresh() async {}
  Widget build(BuildContext context) {
    return FlatButton(onPressed: () async {
      String label = 'a';
      await Db().rename('x');
      await refresh();
    }, child: Text('Rename'));
  }
}
`,
  'lib/b/b_screen.dart': `import 'package:flutter/material.dart';
import 'body.dart';

class BScreen extends StatelessWidget {
  Widget build(BuildContext context) => Scaffold(body: Body());
}
`,
  'lib/b/body.dart': `import 'package:flutter/material.dart';
import 'package:quirk/db.dart';

class Body extends StatelessWidget {
  final _pages = const <Widget>[Pane()];
  Widget build(BuildContext context) {
    return Column(children: [
      FlatButton(onPressed: () => Db().search(true, 'q'), child: Text('Search')),
      Text.rich(TextSpan(text: 'Back', recognizer: TapGestureRecognizer()..onTap = () => Navigator.pushNamed(context, '/a'))),
      _pages[0],
    ]);
  }
}

class Pane extends StatelessWidget {
  const Pane();
  Widget build(BuildContext context) {
    return FlatButton(onPressed: () => Db().rename('y'), child: Text('Pane'));
  }
}
`,
  'lib/broken.dart': `import 'package:flutter/material.dart';
import 'package:quirk/db.dart';

class BrokenScreen extends StatelessWidget {
  Widget build(BuildContext context) {
    return FlatButton(onPressed: () { Db().rename('x'); var = = ; }, child: Text('Go'));
  }
}
`,
}
